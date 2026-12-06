// [INPUT]: a conversation title as the Mac states it (the agent's own auto title, a session's first prompt).
// [OUTPUT]: cleanTitle — the same title without the scaffolding an agent wraps it in.
// [POS]: Pure phone-side tidy-up shared by every list that names a chat or a session (Chats, Sessions, the history page, the Chat header).
//        It only removes what carries no meaning — a first line, a `Request:` style label, quotes and markdown marks, a trailing full
//        stop — and never rewrites words, so a title still matches what the desktop shows; with nothing left it hands the original back.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
const LABEL = /^(?:unspecified request|user request|request|task|prompt|query|untitled)\s*[:：\-–—]\s*/i;
const WRAP = /^(?:["'“”‘’`]+|#+\s+|\*{1,2}|_{1,2})|(?:["'“”‘’`]+|\*{1,2}|_{1,2})$/g;

export function cleanTitle(raw: string): string {
  const first = raw.split(/\r?\n/).find((line) => line.trim() !== '') ?? '';
  let title = first.replace(/\s+/g, ' ').trim();
  title = title.replace(LABEL, '').replace(WRAP, '').trim();
  title = title.replace(/[.。]+$/, '').trim();
  return title === '' ? raw.trim() : title;
}
