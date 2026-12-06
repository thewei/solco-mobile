// [INPUT]: a past session's conversation (Host `GET /sessions/{id}/conversation`, read-only, addressed by the catalog's session id).
// [OUTPUT]: `SESSION_PAGE`, `nextSessionLimit` (how far "Earlier messages" widens the window), `sessionHistoryFrame` (the chat frame it
//           renders as), `asSessionHistory` (the view model with the composer, dock and sub-agent drawer off) and `sessionHistoryOps`
//           (the ChatOps of a page that cannot act: every verb refuses, every `can…` is false, only `older` is live).
// [POS]: pure adapter behind the phone's Sessions history page (2026-12-06): the transcript of an ended session through the same shared
//        Chat view a running pane uses, `readOnly` so there is no composer — what you can do with it (Continue, Trash) lives in the
//        screen's bar and ⋮ menu, as on the desktop sidebar. No IO, no state.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import type { ChatFrame, SessionConversation } from '@/contracts/host-v3';

import type { ChatOps } from './chat-controller';
import type { ChatViewModel } from './chat-view-model';

/** The Host's default window (messages); "Earlier messages" asks for this many more each time. */
export const SESSION_PAGE = 60;

export const nextSessionLimit = (current: number | undefined): number => (current ?? SESSION_PAGE) + SESSION_PAGE;

/** The conversation id the view and its controller know the page by; a pane id never looks like this. */
export const sessionChatId = (sessionId: string): string => `session-${sessionId}`;

export function sessionHistoryFrame(conversation: SessionConversation): ChatFrame {
  // Not carried: `working` — a tail the stopped session will never finish.
  const { sessionId, working, ...state } = conversation;
  void working;
  return { t: 'chat', paneId: sessionChatId(sessionId), agentStatus: 'idle', state };
}

/** The transcript alone: no composer, no cards, and the sub-agent drawer (a live-pane route) off. */
export function asSessionHistory(model: ChatViewModel): ChatViewModel {
  return { ...model, readOnly: true, features: { ...model.features, subagentDrawer: false } };
}

const READ_ONLY = 'This is a past conversation. Continue it to talk to the agent.';
const refuse = (): Promise<never> => Promise.reject(new Error(READ_ONLY));

export function sessionHistoryOps(onOlder: () => void): ChatOps {
  return {
    send: refuse,
    stop: refuse,
    answer: refuse,
    catalog: refuse,
    openTerminal: () => undefined,
    older: onOlder,
    files: () => Promise.resolve([]),
    canReview: () => false,
    review: () => undefined,
    canQueue: () => false,
    queue: refuse,
    cancelQueued: refuse,
    cancelQueuedItem: refuse,
    canEdit: () => false,
    editQueuedItem: refuse,
    moveQueuedItem: refuse,
    subagent: refuse,
    canAttach: () => false,
    pickFile: () => Promise.resolve(null),
    uploadFile: refuse,
    canVoice: () => false,
    transcribe: refuse,
    openMicrophoneSettings: () => undefined,
  };
}
