// [INPUT]: the pane's Host chat stream (phase + frame, plus pending launch hints), the pane's agent status,
//          and injected Host operations (`ChatOps`: send, stop, answer, catalog, queue, files, attachments, voice, subagents).
// [OUTPUT]: `createNativeChatController` — owns the strongly typed `ChatViewModel` for native React Native Chat & Composer
//           components, exposing direct typed methods without WebView string-RPC overhead.
// [POS]: the phone's counterpart of the desktop Chat controller, independent of any WebView bridge.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: no IO of its own (operations are injected); a refused or failed operation changes nothing but the error
//             surfaced to the caller; seq grows with every state built so consumers drop stale snapshots.
import type { ChatAnswerRequest, ChatCatalog, ChatFrame, SubagentView } from '@/contracts/host-v3';
import type { PickedAttachment } from '@/lib/attachment';

import {
  DEFAULT_CHAT_FEATURES,
  EMPTY_CHAT_CATALOG,
  echoConfirmed,
  toChatViewCatalog,
  toChatViewModel,
  type ChatViewCatalog,
  type ChatViewInput,
  type ChatViewModel,
} from './chat-view-model';

/** How long a just-sent prompt stands in as a user row before the transcript must have confirmed it. */
export const ECHO_TTL_MS = 20_000;

export interface ChatOps {
  /** Rejects with the sentence the UI shows (a Host refusal already mapped to words). */
  send(text: string, interrupt: boolean): Promise<void>;
  stop(): Promise<void>;
  answer(request: ChatAnswerRequest): Promise<void>;
  /** The agent's own `/` `$` rows and models (the Host reads them; nothing runs). */
  catalog(): Promise<ChatCatalog>;
  openTerminal(): void;
  /** Asks the stream for the previous page; the next frame carries it. */
  older(): void;
  /** Entry names of the project folder matching the `@` token. */
  files(token: string): Promise<string[]>;
  /** Whether this pane's Workspace has a Git view on the phone. */
  canReview(): boolean;
  /** Opens it: the Changes list, or that file's diff when `path` names one (client-local navigation). */
  review(path: string): void;
  /** Files changed in that Workspace, when its Git status is known. */
  changedFiles?(): number | undefined;
  /** Whether the Host queues follow-ups (`capabilities.queue`). */
  canQueue(): boolean;
  /** Parks the text behind the running turn on the Mac. */
  queue(text: string): Promise<void>;
  /** Withdraws the queued follow-up (all of it). */
  cancelQueued(): Promise<void>;
  /** Withdraws one stacked follow-up by its id. */
  cancelQueuedItem(requestId: string): Promise<void>;
  /** Whether the Host rewrites and reorders queued rows (`capabilities.queueEdit`). */
  canEdit(): boolean;
  /** Rewrites one unclaimed stacked follow-up. */
  editQueuedItem(requestId: string, text: string): Promise<void>;
  /** Moves one stacked follow-up to list index `to`. */
  moveQueuedItem(requestId: string, to: number): Promise<void>;
  /** One sub-agent's own transcript for the drawer. */
  subagent(id: string): Promise<SubagentView>;
  /** Whether the Host takes uploads (`capabilities.attachments`). */
  canAttach(): boolean;
  /** The system picker; null when the user cancelled. */
  pickFile(): Promise<PickedAttachment | null>;
  /** Saves one file on the Mac and resolves with its path for the `@path` mention. */
  uploadFile(file: PickedAttachment): Promise<string>;
  /** Whether dictation is on (`capabilities.voice`). */
  canVoice(): boolean;
  /** Sends one recorded clip (base64) to the Mac's Voice source and resolves with the text. */
  transcribe(audioBase64: string, mime: string): Promise<string>;
  /** Opens the app's system settings so a denied microphone can be allowed. */
  openMicrophoneSettings(): void;
  /** The agent's display name before any conversation states one (new-session draft). */
  provider?(): string | undefined;
  /** The chosen model id before any conversation states one (new-session draft). */
  model?(): string | undefined;
  /** Records a model selection in draft mode without launching or sending a chat message. */
  switchModel?(id: string): Promise<void> | void;
  /** Whether the conversation outline (TOC) rail is enabled. Default false. */
  outline?(): boolean;
}

export interface StreamInput {
  phase: 'connecting' | 'live' | 'reconnecting' | 'none' | 'gone';
  frame: ChatFrame | null;
  /** The pane's agent status from the tree: all that is known before a conversation exists. */
  fallbackStatus?: string;
  /** Overrides the no-conversation surface (a pending launch shows its echo or invite instead). */
  waiting?: boolean;
  /** There is no pane behind this stream yet: the invite offers no Open Terminal. */
  draft?: boolean;
  /** The echo row stands but its delivery is no longer in progress (a failed start). */
  echoSettled?: boolean;
  /** One line above the composer (a failed start), overriding the queue view's line. */
  outcome?: string;
}

const NOT_YET = 'Not available.';

export interface NativeChatController {
  feed(input: StreamInput): void;
  /** Stands a prompt in as a user row for a launch the view did not send itself (the pending hand-off). */
  prime(text: string): void;
  state(): ChatViewModel;
  send(text: string): Promise<ChatViewModel>;
  interruptAndSend(text: string): Promise<ChatViewModel>;
  stop(): Promise<ChatViewModel>;
  cancelQueued(): Promise<ChatViewModel>;
  cancelQueuedItem(requestId: string): Promise<ChatViewModel>;
  editQueuedItem(requestId: string, text: string): Promise<ChatViewModel>;
  reorderQueued(requestId: string, to: number): Promise<ChatViewModel>;
  older(): ChatViewModel;
  answerInteraction(interactionId: string, option: string): Promise<ChatViewModel>;
  answerInteractionMulti(interactionId: string, options: readonly string[]): Promise<ChatViewModel>;
  answerInteractionText(interactionId: string, option: string, text: string): Promise<ChatViewModel>;
  catalog(): Promise<ChatViewCatalog>;
  switchModel(id: string): Promise<ChatViewModel>;
  files(token: string): Promise<string[]>;
  pickAttachment(): Promise<string>;
  saveAttachment(file: PickedAttachment): Promise<string>;
  transcribe(audioBase64: string, mime: string): Promise<string>;
  openTerminal(): void;
  openMicrophoneSettings(): void;
  reviewChanges(path?: string): void;
  openSubagent(id: string): Promise<SubagentView>;
  dispose(): void;
}

export function createNativeChatController(
  paneId: string,
  ops: ChatOps,
  onChange: (state: ChatViewModel) => void,
): NativeChatController {
  let input: StreamInput = { phase: 'connecting', frame: null };
  let echo = '';
  let echoTimer: ReturnType<typeof setTimeout> | undefined;
  let answeredId: string | null = null;
  let queuedLocal = '';
  let queueCancelled = false;
  let queuedOverride: ChatViewInput['queuedOverride'];
  let seq = 0;
  let current: ChatViewModel;
  let catalogPromise: Promise<{ view: ChatViewCatalog; verb: string }> | undefined;

  const loadCatalog = () => {
    catalogPromise ??= ops.catalog().then(
      (c) => ({ view: toChatViewCatalog(c), verb: c.modelVerb ?? '' }),
      () => {
        catalogPromise = undefined;
        return { view: EMPTY_CHAT_CATALOG, verb: '' };
      },
    );
    return catalogPromise;
  };

  const build = (): ChatViewModel => {
    seq += 1;
    current = toChatViewModel({
      paneId,
      seq,
      frame: input.frame,
      fallbackStatus: input.fallbackStatus,
      provider: ops.provider?.(),
      model: ops.model?.(),
      echo,
      loading: input.phase === 'connecting' && echo === '' && input.waiting !== true,
      waiting: input.waiting,
      draft: input.draft,
      echoSettled: input.echoSettled,
      outcome: input.outcome,
      answeredId,
      queuedLocal,
      queueCancelled,
      queuedOverride,
      canReview: ops.canReview(),
      changedFiles: ops.changedFiles?.(),
      outline: ops.outline?.() ?? false,
      features: {
        ...DEFAULT_CHAT_FEATURES,
        voice: ops.canVoice(),
        attach: ops.canAttach(),
        queue: ops.canQueue(),
        edit: ops.canQueue() && ops.canEdit(),
        reorder: ops.canQueue() && ops.canEdit(),
      },
    });
    return current;
  };

  const emit = () => onChange(build());

  const enqueue = async (text: string): Promise<ChatViewModel> => {
    await ops.queue(text);
    queuedLocal = text;
    queueCancelled = false;
    return build();
  };

  const bridgeQueue = (
    change: (items: NonNullable<ChatViewModel['queuedItems']>) => NonNullable<ChatViewModel['queuedItems']>,
  ): ChatViewModel => {
    const items = input.frame?.queued?.items;
    if (items) {
      const base = JSON.stringify(items);
      const source = queuedOverride?.base === base ? queuedOverride.items : items;
      queuedOverride = { base, items: change(source) };
    }
    return build();
  };

  const clearEcho = () => {
    echo = '';
    if (echoTimer) clearTimeout(echoTimer);
    echoTimer = undefined;
  };

  build();

  const prime = (text: string) => {
    clearEcho();
    echo = text;
    emit();
  };

  const deliver = async (text: string, interrupt: boolean): Promise<ChatViewModel> => {
    await ops.send(text, interrupt);
    clearEcho();
    echo = text;
    echoTimer = setTimeout(() => {
      clearEcho();
      emit();
    }, ECHO_TTL_MS);
    return build();
  };

  const answer = async (request: ChatAnswerRequest): Promise<ChatViewModel> => {
    await ops.answer(request);
    answeredId = request.interactionId;
    return build();
  };

  return {
    feed(next) {
      input = next;
      if (echo && echoConfirmed(next.frame, echo)) clearEcho();
      const id = next.frame?.interaction?.id;
      if (!id) answeredId = null;
      if (next.frame?.queued) queuedLocal = '';
      else if (next.frame && queuedLocal && next.frame.agentStatus !== 'working') queuedLocal = '';
      if (!next.frame?.queued) queueCancelled = false;
      if (queuedOverride) {
        const nextItems = next.frame?.queued?.items;
        if (!nextItems || JSON.stringify(nextItems) !== queuedOverride.base) queuedOverride = undefined;
      }
      emit();
    },
    prime,
    state: () => current,
    async send(text) {
      if (current.disposition === 'queue' && ops.canQueue()) return enqueue(text);
      return deliver(text, false);
    },
    async interruptAndSend(text) {
      return deliver(text, true);
    },
    async stop() {
      await ops.stop();
      return build();
    },
    async cancelQueued() {
      if (ops.canQueue()) {
        await ops.cancelQueued();
        queuedLocal = '';
        queueCancelled = true;
        queuedOverride = undefined;
      }
      return build();
    },
    async cancelQueuedItem(requestId) {
      if (ops.canQueue()) {
        await ops.cancelQueuedItem(requestId);
        queuedLocal = '';
        return bridgeQueue((items) => items.filter((item) => item.id !== requestId));
      }
      return build();
    },
    async editQueuedItem(requestId, text) {
      if (!ops.canQueue() || !ops.canEdit()) return build();
      const trimmed = text.trim();
      await ops.editQueuedItem(requestId, trimmed);
      return bridgeQueue((items) => items.map((item) => (item.id === requestId ? { ...item, text: trimmed } : item)));
    },
    async reorderQueued(requestId, to) {
      if (!ops.canQueue() || !ops.canEdit()) return build();
      await ops.moveQueuedItem(requestId, to);
      return bridgeQueue((items) => {
        const at = items.findIndex((item) => item.id === requestId);
        if (at === -1) return items;
        const next = items.slice();
        const row = next.splice(at, 1)[0];
        if (!row) return items;
        next.splice(Math.min(Math.max(to, 0), next.length), 0, row);
        return next;
      });
    },
    older() {
      ops.older();
      return build();
    },
    answerInteraction(interactionId, option) {
      return answer({ interactionId, option });
    },
    answerInteractionMulti(interactionId, options) {
      return answer({ interactionId, options: [...options] });
    },
    answerInteractionText(interactionId, option, text) {
      return answer({ interactionId, option, text });
    },
    async catalog() {
      return (await loadCatalog()).view;
    },
    async switchModel(id) {
      const trimmed = id.trim();
      if (trimmed === '' || /[\r\n]/.test(trimmed)) throw new Error('Invalid model.');
      const { verb } = await loadCatalog();
      if (verb === '') throw new Error('This agent switches models through its own picker.');
      if (input.draft) {
        if (!ops.switchModel) throw new Error('Start the session before switching models.');
        await ops.switchModel(trimmed);
        return build();
      }
      await ops.send(`${verb}${trimmed}`, false);
      return build();
    },
    files(token) {
      return ops.files(token).catch(() => []);
    },
    async pickAttachment() {
      if (!ops.canAttach()) throw new Error(NOT_YET);
      const file = await ops.pickFile();
      return file ? ops.uploadFile(file) : '';
    },
    saveAttachment(file) {
      if (!ops.canAttach()) throw new Error(NOT_YET);
      return ops.uploadFile(file);
    },
    transcribe(audioBase64, mime) {
      if (!ops.canVoice()) throw new Error(NOT_YET);
      return ops.transcribe(audioBase64, mime);
    },
    openTerminal() {
      ops.openTerminal();
    },
    openMicrophoneSettings() {
      ops.openMicrophoneSettings();
    },
    reviewChanges(path = '') {
      if (ops.canReview()) ops.review(path);
    },
    openSubagent(id) {
      return ops.subagent(id);
    },
    dispose: clearEcho,
  };
}
