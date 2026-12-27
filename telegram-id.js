/** Lists the people who have messaged the bot, as "id  name". */
export async function findChats(token) {
  const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates`);
  const data = await res.json();
  if (!data.ok) throw new Error(`Telegram refused the token: ${data.description}`);
  const chats = data.result.map((update) => update.message?.chat).filter((chat) => chat?.type === 'private');
  return [...new Map(chats.map((chat) => [chat.id, `${chat.id}  ${chat.first_name}`])).values()];
}

if (import.meta.main) {
  const chats = await findChats(process.env.TELEGRAM_BOT_TOKEN);
  console.log(chats.join('\n') || 'No messages yet. Send your bot a message in Telegram, then run this again.');
}
