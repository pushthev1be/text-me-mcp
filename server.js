import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { createProvider } from './providers.js';

const hash = (value) => createHash('sha256').update(value).digest();
const reply = (result) => ({ content: [{ type: 'text', text: JSON.stringify(result) }] });

/** Returns a function that makes an MCP server. All of them share one daily limit. */
export function mcpServerFactory(env) {
  const dailyLimit = Number(env.DAILY_LIMIT || 20);
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1) throw new Error('DAILY_LIMIT must be a whole number above 0.');
  const provider = createProvider(env);
  let day = '';
  let used = 0;

  function countMessage() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) {
      day = today;
      used = 0;
    }
    if (used >= dailyLimit) throw new Error(`Daily limit of ${dailyLimit} messages reached. Nothing was sent.`);
    used += 1;
  }

  return () => {
    const server = new McpServer({ name: 'text-me', version: '1.0.0' });
    server.registerTool('text_me', {
      title: 'Text me',
      description:
        "Send a message to the account owner's own phone. It cannot message anyone else. " +
        'Use it when they asked to be texted, or for something urgent they asked to be told about. ' +
        'Keep it short and leave out passwords, codes and other secrets. ' +
        'The result means the message was accepted, not delivered. Do not resend after an error that says it may have gone out.',
      inputSchema: { message: z.string().trim().min(1).max(1000).describe('The text to send') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, async ({ message }) => {
      countMessage();
      return reply(await provider.send(message));
    });
    if (provider.status) server.registerTool('check_text', {
      title: 'Check a text',
      description: 'Check whether a message sent with text_me was delivered, and why not if it failed.',
      inputSchema: { id: z.string().regex(/^[A-Za-z0-9-]+$/).describe('The id returned by text_me') },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async ({ id }) => reply(await provider.status(id)));
    return server;
  };
}

export function createApp(env) {
  if ((env.CONNECTOR_KEY ?? '').length < 32) throw new Error('CONNECTOR_KEY must be at least 32 characters.');
  const createMcpServer = mcpServerFactory(env);
  const expected = hash(`Bearer ${env.CONNECTOR_KEY}`);

  return createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/health') return res.end('ok');
    if (path !== '/mcp') return res.writeHead(404).end();
    if (!timingSafeEqual(hash(req.headers.authorization ?? ''), expected)) return res.writeHead(401).end();
    if (req.method !== 'POST') return res.writeHead(405, { allow: 'POST' }).end();

    const server = createMcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => server.close());
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
}

if (import.meta.main) {
  const envFile = join(import.meta.dirname, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  if (process.argv.includes('--stdio')) {
    await mcpServerFactory(process.env)().connect(new StdioServerTransport());
  } else {
    const port = process.env.PORT || 3000;
    createApp(process.env).listen(port, () => console.log(`text-me listening on ${port}`));
  }
}
