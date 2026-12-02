// Transitional WebView-bridge adapter during M1–M3 migration; canonical controller is `@/features/chat/chat-controller`.
import {
  createNativeChatController,
  ECHO_TTL_MS,
  type ChatOps,
  type StreamInput,
} from '@/features/chat/chat-controller';
import type { PageState } from './page-state';

export { ECHO_TTL_MS, type ChatOps, type StreamInput };

export interface ChatController {
  feed(input: StreamInput): void;
  prime(text: string): void;
  state(): PageState;
  call(method: string, args: readonly unknown[]): Promise<unknown>;
  dispose(): void;
}

const str = (value: unknown) => (typeof value === 'string' ? value : '');

export function createChatController(paneId: string, ops: ChatOps, onChange: (state: PageState) => void): ChatController {
  const native = createNativeChatController(paneId, ops, onChange);
  return {
    feed: native.feed,
    prime: native.prime,
    state: native.state,
    dispose: native.dispose,
    async call(method, args) {
      switch (method) {
        case 'chat.CancelQueued':
          return native.cancelQueued();
        case 'chat.CancelQueuedItem':
          return native.cancelQueuedItem(str(args[0]));
        case 'chat.EditQueuedItem':
          return native.editQueuedItem(str(args[0]), str(args[1]));
        case 'chat.ReorderQueued':
          return native.reorderQueued(str(args[0]), Number(args[1]));
        case 'chat.Older':
          return native.older();
        case 'chat.Snapshot':
        case 'chat.LinkSession':
          return native.state();
        case 'chat.Send':
          return native.send(str(args[0]));
        case 'chat.InterruptAndSend':
          return native.interruptAndSend(str(args[0]));
        case 'chat.Stop':
          return native.stop();
        case 'chat.AnswerInteraction':
          return native.answerInteraction(str(args[0]), str(args[1]));
        case 'chat.AnswerInteractionMulti':
          return native.answerInteractionMulti(str(args[0]), Array.isArray(args[1]) ? args[1].map(str) : []);
        case 'chat.AnswerInteractionText':
          return native.answerInteractionText(str(args[0]), str(args[1]), str(args[2]));
        case 'chat.OpenTerminal':
          native.openTerminal();
          return undefined;
        case 'chat.Catalog':
          return native.catalog();
        case 'chat.SwitchModel':
          return native.switchModel(str(args[0]));
        case 'chat.ListFiles':
          return native.files(str(args[0]));
        case 'chat.ContextUsage': {
          const s = native.state();
          return { used: s.contextTokens ?? 0, window: s.contextWindow ?? 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        }
        case 'chat.PickAttachment':
          return native.pickAttachment();
        case 'chat.SaveAttachment':
          return native.saveAttachment({ dataBase64: str(args[0]), mime: str(args[1]), name: str(args[2]) });
        case 'chat.ReviewChanges':
          native.reviewChanges(str(args[0]));
          return undefined;
        case 'chat.ShowContextMenu':
          return undefined;
        case 'chat.OpenMicrophoneSettings':
          native.openMicrophoneSettings();
          return undefined;
        case 'chat.OpenSubagent':
          return native.openSubagent(str(args[0]));
        case 'chat.Transcribe':
          return native.transcribe(str(args[0]), str(args[1]));
        default:
          throw new Error(`Unknown call ${method}`);
      }
    },
  };
}
