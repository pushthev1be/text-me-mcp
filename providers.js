import { randomUUID } from 'node:crypto';

function errorText(data) {
  const error = data?.errors?.[0] ?? data?.error ?? data;
  if (typeof error === 'string') return error;
  const text = error?.message ?? error?.detail ?? error?.title ?? error?.description ?? data?.message ?? 'no details';
  return error?.code ? `${error.code} ${text}` : text;
}

async function request(name, url, { headers, json, form } = {}) {
  const options = { headers: { ...headers }, signal: AbortSignal.timeout(15_000) };
  if (json) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(json);
  } else if (form) {
    options.body = new URLSearchParams(form);
  }
  if (options.body) options.method = 'POST';

  let res;
  try {
    res = await fetch(url, options);
  } catch (err) {
    throw new Error(`No answer from ${name} (${err.name}). A message may still have gone out.`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${name} refused the request (${res.status}): ${errorText(data)}`);
  if (!data) throw new Error(`${name} sent an unreadable answer. A message may still have gone out.`);
  return data;
}

const basic = (user, password) => ({ authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` });
const digits = (phone) => phone.slice(1);

// send() returns { id, status }. Providers without a delivery lookup leave out status().

function telegram(env) {
  return {
    async send(text) {
      const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
      const data = await request('Telegram', url, { json: { chat_id: env.TELEGRAM_CHAT_ID, text } });
      return { id: String(data.result.message_id), status: 'sent' };
    },
  };
}

function twilio(env) {
  const base = `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages`;
  const headers = basic(env.TWILIO_API_KEY, env.TWILIO_API_SECRET);
  const sender = env.TWILIO_FROM.startsWith('MG') ? 'MessagingServiceSid' : 'From';
  return {
    async send(text) {
      const form = { To: env.MY_PHONE, [sender]: env.TWILIO_FROM, Body: text };
      const data = await request('Twilio', `${base}.json`, { headers, form });
      return { id: data.sid, status: data.status };
    },
    async status(id) {
      const data = await request('Twilio', `${base}/${id}.json`, { headers });
      const reason = data.error_code ? `${data.error_code} ${data.error_message ?? ''}`.trim() : null;
      return { id, status: data.status, reason };
    },
  };
}

function sent(env) {
  const url = 'https://api.sent.dm/v3/messages';
  const headers = { 'x-api-key': env.SENT_API_KEY };
  return {
    async send(text) {
      const content = env.SENT_TEMPLATE_ID
        ? { template: { id: env.SENT_TEMPLATE_ID, parameters: { [env.SENT_TEMPLATE_PARAM || 'message']: text } } }
        : { text };
      const { data } = await request('Sent', url, {
        headers: { ...headers, 'idempotency-key': randomUUID() },
        json: { to: [env.MY_PHONE], ...content, sandbox: env.SENT_SANDBOX === 'true' },
      });
      return { id: data.recipients[0].message_id, status: data.status };
    },
    async status(id) {
      const { data } = await request('Sent', `${url}/${id}`, { headers });
      return { id, status: data.status, reason: data.events?.findLast((e) => e.reason)?.reason ?? null };
    },
  };
}

function telnyx(env) {
  const url = 'https://api.telnyx.com/v2/messages';
  const headers = { authorization: `Bearer ${env.TELNYX_API_KEY}` };
  return {
    async send(text) {
      const { data } = await request('Telnyx', url, { headers, json: { to: env.MY_PHONE, from: env.TELNYX_FROM, text } });
      return { id: data.id, status: data.to[0].status };
    },
    async status(id) {
      const { data } = await request('Telnyx', `${url}/${id}`, { headers });
      return { id, status: data.to[0].status, reason: data.errors?.[0] ? errorText(data) : null };
    },
  };
}

function plivo(env) {
  const url = `https://api.plivo.com/v1/Account/${env.PLIVO_AUTH_ID}/Message/`;
  const headers = basic(env.PLIVO_AUTH_ID, env.PLIVO_AUTH_TOKEN);
  return {
    async send(text) {
      const data = await request('Plivo', url, { headers, json: { src: env.PLIVO_FROM, dst: env.MY_PHONE, text } });
      return { id: data.message_uuid[0], status: 'queued' };
    },
    async status(id) {
      const data = await request('Plivo', `${url}${id}/`, { headers });
      const failed = data.error_code && data.error_code !== '000';
      return { id, status: data.message_state, reason: failed ? `Plivo error ${data.error_code}` : null };
    },
  };
}

function vonage(env) {
  return {
    async send(text) {
      const data = await request('Vonage', 'https://rest.nexmo.com/sms/json', {
        headers: basic(env.VONAGE_API_KEY, env.VONAGE_API_SECRET),
        form: { from: env.VONAGE_FROM.replace('+', ''), to: digits(env.MY_PHONE), text, type: 'unicode' },
      });
      // Vonage reports failures inside a 200 response.
      const message = data.messages[0];
      if (message.status !== '0') throw new Error(`Vonage refused the request: ${message.status} ${message['error-text'] ?? ''}`);
      return { id: message['message-id'], status: 'accepted' };
    },
  };
}

function termii(env) {
  return {
    async send(text) {
      const data = await request('Termii', new URL('/api/sms/send', env.TERMII_BASE_URL), {
        json: {
          api_key: env.TERMII_API_KEY, to: digits(env.MY_PHONE), from: env.TERMII_FROM,
          sms: text, type: 'plain', channel: env.TERMII_CHANNEL || 'generic',
        },
      });
      if (data.code !== 'ok') throw new Error(`Termii refused the request: ${errorText(data)}`);
      return { id: String(data.message_id_str ?? data.message_id), status: 'accepted' };
    },
  };
}

function textbee(env) {
  return {
    async send(text) {
      const { data } = await request('textbee', 'https://api.textbee.dev/api/v1/gateway/send-sms', {
        headers: { 'x-api-key': env.TEXTBEE_API_KEY, 'idempotency-key': randomUUID() },
        json: { recipients: [env.MY_PHONE], message: text },
      });
      return { id: data.smsBatchId, status: 'queued' };
    },
  };
}

const phone = { MY_PHONE: 'Your phone number, like +15551234567' };

// `settings` are required. The setup script asks for them in this order.
export const PROVIDERS = {
  telegram: { label: 'Telegram bot (free, not SMS)', create: telegram, settings: {
    TELEGRAM_BOT_TOKEN: 'Bot token from @BotFather', TELEGRAM_CHAT_ID: 'Your chat id' } },
  twilio: { label: 'Twilio', create: twilio, settings: { ...phone,
    TWILIO_ACCOUNT_SID: 'Account SID (AC...)', TWILIO_API_KEY: 'API key SID (SK...)', TWILIO_API_SECRET: 'API key secret',
    TWILIO_FROM: 'Twilio number (+...) or Messaging Service SID (MG...)' } },
  sent: { label: 'Sent (sent.dm)', create: sent, settings: { ...phone, SENT_API_KEY: 'API key' } },
  telnyx: { label: 'Telnyx', create: telnyx, settings: { ...phone, TELNYX_API_KEY: 'API key', TELNYX_FROM: 'Telnyx number (+...)' } },
  plivo: { label: 'Plivo', create: plivo, settings: { ...phone,
    PLIVO_AUTH_ID: 'Auth ID', PLIVO_AUTH_TOKEN: 'Auth token', PLIVO_FROM: 'Plivo number (+...)' } },
  vonage: { label: 'Vonage', create: vonage, settings: { ...phone,
    VONAGE_API_KEY: 'API key', VONAGE_API_SECRET: 'API secret', VONAGE_FROM: 'Vonage number or sender name' } },
  termii: { label: 'Termii', create: termii, settings: { ...phone,
    TERMII_BASE_URL: 'Base URL from your Termii dashboard (https://...)', TERMII_API_KEY: 'API key', TERMII_FROM: 'Approved sender ID' } },
  textbee: { label: 'textbee (your own Android phone)', create: textbee, settings: { ...phone, TEXTBEE_API_KEY: 'API key' } },
};

export function createProvider(env) {
  if (!Object.hasOwn(PROVIDERS, env.PROVIDER ?? '')) {
    throw new Error(`PROVIDER must be one of: ${Object.keys(PROVIDERS).join(', ')}.`);
  }
  const { create, settings } = PROVIDERS[env.PROVIDER];
  const missing = Object.keys(settings).filter((key) => !env[key]);
  if (missing.length) throw new Error(`Missing settings: ${missing.join(', ')}`);
  if (settings.MY_PHONE && !/^\+[1-9]\d{6,14}$/.test(env.MY_PHONE)) throw new Error('MY_PHONE must look like +15551234567.');
  if (env.PROVIDER === 'termii' && !env.TERMII_BASE_URL.startsWith('https://')) throw new Error('TERMII_BASE_URL must start with https://.');
  return create(env);
}
