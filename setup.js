import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { PROVIDERS, createProvider } from './providers.js';
import { findChats } from './telegram-id.js';

const envFile = join(import.meta.dirname, '.env');
if (existsSync(envFile)) {
  console.error('.env already exists. Edit it, or rename it and run setup again.');
  process.exit(1);
}

const input = createInterface({ input: process.stdin, output: process.stdout });
input.on('close', () => process.exit(1));
async function ask(question) {
  for (;;) {
    const answer = (await input.question(`${question}: `)).trim();
    if (answer) return answer;
  }
}

const names = Object.keys(PROVIDERS);
names.forEach((name, i) => console.log(`${i + 1}. ${PROVIDERS[name].label}`));
let name;
while (!name) name = names[Number(await ask('\nWhich provider? Enter a number')) - 1];

const env = { PROVIDER: name };
for (const [key, hint] of Object.entries(PROVIDERS[name].settings)) {
  if (key === 'TELEGRAM_CHAT_ID') {
    await input.question('Now send your bot any message in Telegram, then press Enter here. ');
    console.log((await findChats(env.TELEGRAM_BOT_TOKEN)).join('\n') || 'No messages found yet.');
  }
  env[key] = await ask(hint);
}
createProvider(env); // throws if a setting is badly formed

env.DAILY_LIMIT = '20';
env.CONNECTOR_KEY = randomBytes(32).toString('hex');
writeFileSync(envFile, Object.entries(env).map(([key, value]) => `${key}='${value}'\n`).join(''), { mode: 0o600, flag: 'wx' });
console.log('\nSaved to .env. The README shows how to add the server to Claude.');
process.exit(0);
