const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Telegram's answers about the text itself. Sending it again can never work. */
const BAD_TEXT = /can't parse|message is too long|text must be|must be encoded|text is empty/i;

/** The message can never be delivered. Other failures are worth retrying. */
export class Undeliverable extends Error {}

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
      const message = `Telegram ${reply.error_code}: ${reply.description}`;
      if (reply.error_code === 400 && BAD_TEXT.test(reply.description)) throw new Undeliverable(message);
      throw new Error(message);
    }
  };
}
