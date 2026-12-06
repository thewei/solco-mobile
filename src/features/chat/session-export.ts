// [INPUT]: a past session's turns (the chat State the Host served) and its title.
// [OUTPUT]: turnText (what a turn says, tools and thinking left out), searchTurns (the turns that say a word), conversationMarkdown
//           (the whole conversation as Markdown for Copy / Share).
// [POS]: Pure helpers of the Sessions history page's ⋮ menu: Search in conversation, Copy conversation, Share as Markdown — the phone's twin of
//        the desktop reader's Export. Only what was said leaves: the user's words and the agent's replies, never tool input/output, so a
//        shared file carries no command output or secrets a tool happened to print.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import type { ChatTurn } from '@/contracts/host-v3';

export function turnText(turn: ChatTurn): string {
  if (turn.user) return (turn.text ?? '').trim();
  const spoken = (turn.steps ?? []).filter((step) => step.kind === 'narration' && step.text?.trim()).map((step) => step.text!.trim());
  return (spoken.length > 0 ? spoken.join('\n\n') : (turn.narration ?? '')).trim();
}

/** The turns whose words contain `query` (case-insensitive); an empty query keeps all. */
export function searchTurns(turns: readonly ChatTurn[], query: string): ChatTurn[] {
  const words = query.trim().toLowerCase();
  return words === '' ? [...turns] : turns.filter((turn) => turnText(turn).toLowerCase().includes(words));
}

export function conversationMarkdown(title: string, turns: readonly ChatTurn[]): string {
  const blocks = turns
    .map((turn) => ({ who: turn.user ? 'You' : 'Agent', text: turnText(turn) }))
    .filter((block) => block.text !== '')
    .map((block) => `## ${block.who}\n\n${block.text}`);
  return [`# ${title}`, ...blocks].join('\n\n') + '\n';
}
