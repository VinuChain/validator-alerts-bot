const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createSender({ token, chatId, threadId, apiBase = 'https://api.telegram.org' }) {
  return async function send(text) {
    for (let attempt = 1; ; attempt += 1) {
      const res = await fetch(`${apiBase}/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          message_thread_id: threadId,
          text,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const reply = await res.json();
      if (reply.ok) return;
      const retryAfter = reply.parameters?.retry_after;
      if (retryAfter && retryAfter <= 60 && attempt < 3) {
        await sleep(retryAfter * 1000);
        continue;
      }
      throw new Error(`Telegram ${reply.error_code}: ${reply.description}`);
    }
  };
}
