import assert from 'node:assert/strict';
import { once } from 'node:events';
import { afterEach, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from './server.js';

const key = 'k'.repeat(32);
const twilioEnv = {
  CONNECTOR_KEY: key, MY_PHONE: '+15550001111', PROVIDER: 'twilio',
  TWILIO_ACCOUNT_SID: 'AC1', TWILIO_API_KEY: 'SK1', TWILIO_API_SECRET: 'shh', TWILIO_FROM: '+15550002222',
};
const sentEnv = { CONNECTOR_KEY: key, MY_PHONE: '+15550001111', PROVIDER: 'sent', SENT_API_KEY: 'sk' };
const realFetch = globalThis.fetch;
const cleanups = [];

afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(env) {
  const app = createApp(env).listen(0, '127.0.0.1');
  await once(app, 'listening');
  cleanups.push(() => new Promise((done) => { app.close(done); app.closeAllConnections(); }));
  return `http://127.0.0.1:${app.address().port}`;
}

// Only provider calls are faked; the MCP client talks to the server over real HTTP.
async function setup(env, status, body) {
  const calls = [];
  const base = await listen(env);
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith(base)) return realFetch(url, options);
    calls.push({ url: String(url), ...options });
    return Response.json(body, { status });
  };
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
  }));
  cleanups.push(() => client.close());
  const call = (name, args) => client.callTool({ name, arguments: args });
  return { client, calls, call };
}

test('rejects a missing or wrong key', async () => {
  const base = await listen(twilioEnv);
  for (const headers of [{}, { authorization: 'Bearer nope' }]) {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers });
    assert.equal(res.status, 401);
  }
});

test('refuses to start with bad settings', () => {
  assert.throws(() => createApp({ ...twilioEnv, CONNECTOR_KEY: 'short' }), /CONNECTOR_KEY/);
  assert.throws(() => createApp({ ...twilioEnv, TWILIO_FROM: '' }), /TWILIO_FROM/);
  assert.throws(() => createApp({ ...twilioEnv, MY_PHONE: '0800' }), /MY_PHONE/);
  assert.throws(() => createApp({ ...twilioEnv, PROVIDER: 'other' }), /PROVIDER/);
});

test('sends through Twilio to the owner only', async () => {
  const { client, calls, call } = await setup(twilioEnv, 201, { sid: 'SM1', status: 'queued' });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['text_me', 'check_text']);
  assert.deepEqual(Object.keys(tools[0].inputSchema.properties), ['message']);

  const result = await call('text_me', { message: 'hi & bye', to: '+19998887777' });
  assert.deepEqual(JSON.parse(result.content[0].text), { id: 'SM1', status: 'queued' });
  assert.equal(calls[0].url, 'https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json');
  assert.equal(calls[0].headers.authorization, `Basic ${btoa('SK1:shh')}`);
  assert.deepEqual(Object.fromEntries(calls[0].body), { To: '+15550001111', From: '+15550002222', Body: 'hi & bye' });
});

test('uses a Twilio messaging service', async () => {
  const { calls, call } = await setup({ ...twilioEnv, TWILIO_FROM: 'MG1' }, 201, { sid: 'SM1', status: 'accepted' });
  await call('text_me', { message: 'hi' });
  assert.equal(calls[0].body.get('MessagingServiceSid'), 'MG1');
  assert.equal(calls[0].body.has('From'), false);
});

test('sends plain text and templates through Sent', async () => {
  const accepted = { success: true, data: { status: 'QUEUED', recipients: [{ message_id: 'm-1' }] } };
  const plain = await setup(sentEnv, 202, accepted);
  const result = await plain.call('text_me', { message: 'hi' });
  assert.deepEqual(JSON.parse(result.content[0].text), { id: 'm-1', status: 'QUEUED' });
  assert.equal(plain.calls[0].headers['x-api-key'], 'sk');
  assert.deepEqual(JSON.parse(plain.calls[0].body), { to: ['+15550001111'], text: 'hi', sandbox: false });

  const templated = await setup({ ...sentEnv, SENT_TEMPLATE_ID: 't-1', SENT_SANDBOX: 'true' }, 202, accepted);
  await templated.call('text_me', { message: 'hi' });
  assert.deepEqual(JSON.parse(templated.calls[0].body), {
    to: ['+15550001111'], template: { id: 't-1', parameters: { message: 'hi' } }, sandbox: true,
  });
});

test('explains a blocked text', async () => {
  const { calls, call } = await setup(sentEnv, 200, {
    data: { status: 'BLOCKED', events: [{ status: 'QUEUED' }, { status: 'BLOCKED', reason: 'No open conversation' }] },
  });
  const result = await call('check_text', { id: 'm-1' });
  assert.equal(calls[0].url, 'https://api.sent.dm/v3/messages/m-1');
  assert.equal(JSON.parse(result.content[0].text).reason, 'No open conversation');
  assert.equal((await call('check_text', { id: '../x' })).isError, true);
  assert.equal(calls.length, 1);
});

test('passes on provider errors', async () => {
  const { call } = await setup(twilioEnv, 400, { code: 21608, message: 'Number is unverified' });
  const result = await call('text_me', { message: 'hi' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /\(400\): 21608 .*unverified/);
});

test('stops at the daily limit', async () => {
  const { calls, call } = await setup({ ...twilioEnv, DAILY_LIMIT: '1' }, 201, { sid: 'SM1', status: 'queued' });
  await call('text_me', { message: 'one' });
  const result = await call('text_me', { message: 'two' });
  assert.match(result.content[0].text, /Daily limit/);
  assert.equal(calls.length, 1);
});

test('sends through Telegram to the owner only', async () => {
  const env = { CONNECTOR_KEY: key, PROVIDER: 'telegram', TELEGRAM_BOT_TOKEN: '1:abc', TELEGRAM_CHAT_ID: '42' };
  const { client, calls, call } = await setup(env, 200, { ok: true, result: { message_id: 7 } });
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name), ['text_me']);
  const result = await call('text_me', { message: 'hi', chat_id: '99' });
  assert.deepEqual(JSON.parse(result.content[0].text), { id: '7', status: 'sent' });
  assert.equal(calls[0].url, 'https://api.telegram.org/bot1:abc/sendMessage');
  assert.deepEqual(JSON.parse(calls[0].body), { chat_id: '42', text: 'hi' });

  const failing = await setup(env, 403, { ok: false, description: 'bot was blocked by the user' });
  const error = await failing.call('text_me', { message: 'hi' });
  assert.equal(error.isError, true);
  assert.match(error.content[0].text, /403.*blocked by the user/);
  assert.doesNotMatch(error.content[0].text, /1:abc/);
});

// One send and, where the provider has it, one delivery lookup.
const others = {
  telnyx: {
    env: { TELNYX_API_KEY: 'key', TELNYX_FROM: '+15550002222' },
    answer: { data: { id: 'id-1', to: [{ status: 'queued' }] } },
    url: 'https://api.telnyx.com/v2/messages',
    body: { to: '+15550001111', from: '+15550002222', text: 'hi' },
    lookup: 'https://api.telnyx.com/v2/messages/id-1',
  },
  plivo: {
    env: { PLIVO_AUTH_ID: 'MA1', PLIVO_AUTH_TOKEN: 'tok', PLIVO_FROM: '+15550002222' },
    answer: { message_uuid: ['id-1'], message_state: 'delivered', error_code: '000' },
    url: 'https://api.plivo.com/v1/Account/MA1/Message/',
    body: { src: '+15550002222', dst: '+15550001111', text: 'hi' },
    lookup: 'https://api.plivo.com/v1/Account/MA1/Message/id-1/',
  },
  vonage: {
    env: { VONAGE_API_KEY: 'key', VONAGE_API_SECRET: 'shh', VONAGE_FROM: '+15550002222' },
    answer: { messages: [{ status: '0', 'message-id': 'id-1' }] },
    url: 'https://rest.nexmo.com/sms/json',
    body: { from: '15550002222', to: '15550001111', text: 'hi', type: 'unicode' },
  },
  termii: {
    env: { TERMII_BASE_URL: 'https://termii.example', TERMII_API_KEY: 'key', TERMII_FROM: 'Me' },
    answer: { code: 'ok', message_id_str: 'id-1' },
    url: 'https://termii.example/api/sms/send',
    body: { api_key: 'key', to: '15550001111', from: 'Me', sms: 'hi', type: 'plain', channel: 'generic' },
  },
  textbee: {
    env: { TEXTBEE_API_KEY: 'key' },
    answer: { data: { success: true, smsBatchId: 'id-1' } },
    url: 'https://api.textbee.dev/api/v1/gateway/send-sms',
    body: { recipients: ['+15550001111'], message: 'hi' },
  },
};

for (const [name, expected] of Object.entries(others)) {
  test(`sends through ${name}`, async () => {
    const env = { CONNECTOR_KEY: key, MY_PHONE: '+15550001111', PROVIDER: name, ...expected.env };
    const { client, calls, call } = await setup(env, 200, expected.answer);
    const result = await call('text_me', { message: 'hi' });
    assert.equal(JSON.parse(result.content[0].text).id, 'id-1');
    assert.equal(calls[0].url, expected.url);
    assert.equal(calls[0].method, 'POST');
    const { body } = calls[0];
    assert.deepEqual(typeof body === 'string' ? JSON.parse(body) : Object.fromEntries(body), expected.body);

    const { tools } = await client.listTools();
    assert.equal(tools.some((t) => t.name === 'check_text'), Boolean(expected.lookup));
    if (expected.lookup) {
      const check = await call('check_text', { id: 'id-1' });
      assert.equal(JSON.parse(check.content[0].text).reason, null);
      assert.equal(calls[1].url, expected.lookup);
      assert.equal(calls[1].method, undefined);
    }
  });
}

test('catches a Vonage failure inside a 200 answer', async () => {
  const env = { CONNECTOR_KEY: key, MY_PHONE: '+15550001111', PROVIDER: 'vonage', ...others.vonage.env };
  const { call } = await setup(env, 200, { messages: [{ status: '4', 'error-text': 'Bad Credentials' }] });
  const result = await call('text_me', { message: 'hi' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /4 Bad Credentials/);
});

test('runs locally over stdio without a connector key', async () => {
  const { CONNECTOR_KEY, ...env } = twilioEnv;
  const client = new Client({ name: 'test', version: '1' });
  cleanups.push(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['server.js', '--stdio'], env }));
  assert.equal((await client.listTools()).tools.length, 2);
});
