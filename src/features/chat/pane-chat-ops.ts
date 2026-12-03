// [INPUT]: a Host client, the instance and pane a conversation lives on, the Host's capability flags, and the client-local half of
//          ChatOps (navigation, the file picker, the settings link) that only a screen can supply.
// [OUTPUT]: paneChatOps — the whole ChatOps of a live pane (send / stop / answer / catalog / files / queue / attachments / voice /
//           sub-agents, every Host refusal mapped to its sentence); opsThrough — a ChatOps that always calls the latest one in a ref;
//           sentence — a Host failure as the Error the page shows.
// [POS]: The one owner of "what a chat action does on a pane". The Chat screen (which adds its launch and Assistant paths on top)
//        and the Terminal screen (an agent pane's composer) both build their controller from it, so the two composers cannot drift.
//        No React Native imports: pure and tested with a fake client.
// [PROTOCOL]: 变更时更新此头部，然后检查 ../CLAUDE.md
import type { HostClientV3 } from '@/lib/host-client-v3';
import { HostV3Error } from '@/lib/host-client-v3';

import type { ChatOps } from './chat-controller';
import { refusalText } from './refusals';

export const NOT_CONNECTED = 'Not connected.';
const NOT_STARTED = 'The agent has not started yet.';

/** A Host refusal as the sentence the page shows. */
export function sentence(e: unknown): Error {
  const failure = e instanceof HostV3Error ? e : null;
  return new Error(refusalText(failure?.code, failure?.message ?? String(e)));
}

export interface PaneChatEnv {
  client: HostClientV3 | null;
  instance: string | null;
  pane: string | null;
  /** `bootstrap.capabilities` flags the actions read. */
  served: { queue: boolean; queueEdit: boolean; attach: boolean; voice: boolean };
  /** Queueing is also off while a trust prompt holds the first message back. */
  queueBlocked?: boolean;
}

/** What only a screen knows: where "terminal", "review" and the pickers lead. */
export type PaneChatLocal = Pick<ChatOps, 'openTerminal' | 'older' | 'canReview' | 'review' | 'pickFile' | 'openMicrophoneSettings'> &
  Partial<Pick<ChatOps, 'changedFiles' | 'provider' | 'model' | 'switchModel' | 'outline'>>;

/** The ChatOps of a live pane; an action with no client or pane yet rejects with a sentence instead of throwing a TypeError. */
export function paneChatOps(env: PaneChatEnv, local: PaneChatLocal): ChatOps {
  const { client, instance, pane, served } = env;
  const live = (): { client: HostClientV3; instance: string; pane: string } => {
    if (!client || !instance || !pane) throw new Error(NOT_STARTED);
    return { client, instance, pane };
  };
  const wrap = <T>(call: Promise<T>): Promise<T> =>
    call.catch((e: unknown) => {
      throw sentence(e);
    });
  return {
    ...local,
    send: async (text, interrupt) => {
      if (!client || !instance || !pane) throw new Error(NOT_CONNECTED);
      await wrap(client.sendChat(instance, pane, interrupt ? { text, interrupt: true } : { text }));
    },
    stop: async () => {
      if (!client || !instance || !pane) throw new Error(NOT_CONNECTED);
      await wrap(client.stopChat(instance, pane));
    },
    answer: async (request) => {
      if (!client || !instance || !pane) throw new Error(NOT_CONNECTED);
      await wrap(client.answerChat(instance, pane, request));
    },
    catalog: async () => {
      if (!client || !instance || !pane) throw new Error(NOT_CONNECTED);
      return client.chatCatalog(instance, pane);
    },
    files: async (token) => {
      if (!client || !instance || !pane) return [];
      return client.chatFiles(instance, pane, token);
    },
    canQueue: () => served.queue && pane !== null && !env.queueBlocked,
    queue: async (text) => {
      const p = live();
      await wrap(p.client.sendChat(p.instance, p.pane, { text, queue: true }));
    },
    cancelQueued: async () => {
      const p = live();
      await wrap(p.client.cancelQueued(p.instance, p.pane));
    },
    cancelQueuedItem: async (requestId) => {
      const p = live();
      await wrap(p.client.cancelQueuedItem(p.instance, p.pane, requestId));
    },
    canEdit: () => served.queueEdit,
    editQueuedItem: async (requestId, text) => {
      const p = live();
      await wrap(p.client.editQueuedItem(p.instance, p.pane, requestId, text));
    },
    moveQueuedItem: async (requestId, to) => {
      const p = live();
      await wrap(p.client.moveQueuedItem(p.instance, p.pane, requestId, to));
    },
    subagent: async (id) => {
      const p = live();
      return wrap(p.client.chatSubagent(p.instance, p.pane, id));
    },
    canAttach: () => served.attach,
    uploadFile: async (file) => {
      if (!client || !instance) throw new Error(NOT_CONNECTED);
      return wrap(pane ? client.uploadAttachment(instance, pane, file) : client.uploadDraftAttachment(instance, file));
    },
    canVoice: () => served.voice,
    transcribe: async (audioBase64, mime) => {
      if (!client) throw new Error(NOT_CONNECTED);
      const reply = await wrap(client.transcribe({ dataBase64: audioBase64, ...(mime ? { mime } : {}) }));
      return reply.text;
    },
  };
}

/**
 * A ChatOps that forwards every call to whatever `ref` holds when it is called. A controller is built once per conversation, but
 * the ops it needs change with every render (the client reconnects, a capability flips); the ref carries the latest.
 */
export function opsThrough(ref: { current: ChatOps | null }): ChatOps {
  const ops = () => ref.current!;
  return {
    send: (text, interrupt) => ops().send(text, interrupt),
    stop: () => ops().stop(),
    answer: (request) => ops().answer(request),
    catalog: () => ops().catalog(),
    openTerminal: () => ops().openTerminal(),
    older: () => ops().older(),
    files: (token) => ops().files(token),
    canReview: () => ops().canReview(),
    changedFiles: () => ops().changedFiles?.(),
    review: (path) => ops().review(path),
    canQueue: () => ops().canQueue(),
    queue: (text) => ops().queue(text),
    cancelQueued: () => ops().cancelQueued(),
    cancelQueuedItem: (requestId) => ops().cancelQueuedItem(requestId),
    canEdit: () => ops().canEdit(),
    editQueuedItem: (requestId, text) => ops().editQueuedItem(requestId, text),
    moveQueuedItem: (requestId, to) => ops().moveQueuedItem(requestId, to),
    subagent: (id) => ops().subagent(id),
    canAttach: () => ops().canAttach(),
    pickFile: () => ops().pickFile(),
    uploadFile: (file) => ops().uploadFile(file),
    canVoice: () => ops().canVoice(),
    transcribe: (audioBase64, mime) => ops().transcribe(audioBase64, mime),
    openMicrophoneSettings: () => ops().openMicrophoneSettings(),
    provider: () => ops().provider?.(),
    outline: () => ops().outline?.() ?? false,
  };
}
