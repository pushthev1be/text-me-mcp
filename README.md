# text-me-mcp

An MCP server that lets Claude text **your own phone**. Pick a provider, answer a few questions, and ask Claude to "text me when it's done".

- **It can only message you.** The recipient is fixed in your settings, and the tool has no "to" field.
- **It has a daily limit**, 20 messages by default.
- **It runs on your computer or online.** Local use needs no hosting. Online use needs a secret key.

## Providers

| Provider | Sends | Delivery check | Good to know |
|---|---|---|---|
| Telegram | Telegram message | No | Free, works on iPhone and Android |
| Twilio | SMS | Yes | Trial accounts can't send your own text |
| Sent (sent.dm) | SMS, WhatsApp or RCS | Yes | Reply to your Sent number once first, or set `SENT_TEMPLATE_ID` |
| Telnyx | SMS | Yes | |
| Plivo | SMS | Yes | |
| Vonage | SMS | No | Uses Vonage's older SMS API |
| Termii | SMS | No | Copy the base URL from your Termii dashboard |
| textbee | SMS | No | Sends through your own Android phone and SIM |

Many countries make you register before sending SMS, including the US. Check with your provider.

The tests use stand-in provider replies based on each provider's documentation. They never send a real message, so send yourself one before you rely on it.

## Set up

You need Node.js 24.2 or newer.

```sh
git clone https://github.com/pushthev1be/text-me-mcp.git
cd text-me-mcp
npm install
npm run setup
```

Setup asks for your provider and keys, then saves them to `.env`, which git ignores. `.env.example` lists the optional settings.

For Telegram, message **@BotFather** and send `/newbot` to get a token. Setup finds your chat id for you.

## Use it on your computer

Claude Code, with your own path:

```sh
claude mcp add text-me --scope user -- node /path/to/text-me-mcp/server.js --stdio
```

Claude Desktop or Cursor, in the app's MCP config:

```json
{
  "mcpServers": {
    "text-me": {
      "command": "node",
      "args": ["/path/to/text-me-mcp/server.js", "--stdio"]
    }
  }
}
```

Restart the app, then say "text me hello".

## Use it on claude.ai

claude.ai connects from the internet, so the server has to be online.

1. Deploy this repo to any Node 24 host with HTTPS. Build with `npm ci`, start with `npm start`.
2. Copy the values from your `.env` into the host's environment variables. Run one instance, because the daily limit is counted in memory.
3. In claude.ai, open Connectors, then **+ Add**, then **Add custom connector**.
4. Enter `https://<your-host>/mcp`. For sign-in choose **API key**, sent as **Authorization: Bearer**, and paste your `CONNECTOR_KEY`.

**Claude Duet:** apps connected to Claude carry over to Duet, but Anthropic doesn't say whether custom connectors do. This hasn't been confirmed here.

## Tools

- `text_me(message)` sends you a message.
- `check_text(id)` says whether it was delivered, or why it failed. Only for providers with a delivery check.

## Add a provider

Add a function and an entry in `PROVIDERS` in `providers.js`. Setup and validation pick it up from there. Run `npm test`.

## Licence

MIT. Not affiliated with Anthropic or any provider listed.
