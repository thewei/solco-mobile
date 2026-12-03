// [INPUT]: the instance, the agent pane behind the open terminal, that pane's agent status, and the screen's focus callback.
// [OUTPUT]: TerminalAgentComposer — the Chat page's composer (model and effort chips, `/` `$` `@` suggestions, attachments, queue,
//           stop) for an agent pane, drawn under its terminal in place of the plain line field.
// [POS]: The terminal page's answer to "an agent TUI deserves a composer, not a text box": the Chat controller it needs comes from
//        usePaneChat (the same paneChatOps the Chat page uses), so what is typed here reaches the agent exactly as in Chat. Raw keys
//        stay on the key row and in Direct mode. Draws nothing until the pane's first chat state arrives, and never for a plain shell.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { Linking } from 'react-native';

import { NativeChatComposer } from '@/components/chat/native-composer';
import { usePaneChat } from '@/features/chat/use-pane-chat';
import { pickAttachment } from '@/lib/pick-attachment';

const NO_TERMINAL_HOP = () => undefined; // the terminal is already open; "Open terminal" has nowhere to go

export function TerminalAgentComposer({
  instance,
  pane,
  agentStatus,
  onFocusChange,
}: {
  instance: string;
  pane: string;
  agentStatus: string | undefined;
  onFocusChange: (focused: boolean) => void;
}) {
  const { state, controller } = usePaneChat(instance, pane, agentStatus, {
    openTerminal: NO_TERMINAL_HOP,
    older: NO_TERMINAL_HOP,
    canReview: () => false,
    review: NO_TERMINAL_HOP,
    pickFile: async () => {
      try {
        return await pickAttachment();
      } catch (e) {
        throw e instanceof Error ? e : new Error('Could not read the file.');
      }
    },
    openMicrophoneSettings: () => void Linking.openSettings(),
  });
  if (!state) return null;
  return (
    <NativeChatComposer
      conversationId={pane}
      state={state}
      onFocusChange={onFocusChange}
      onSend={async (text) => {
        await controller.send(text);
      }}
      onInterruptAndSend={async (text) => {
        await controller.interruptAndSend(text);
      }}
      onStop={async () => {
        await controller.stop();
      }}
      onLoadCatalog={() => controller.catalog()}
      onSwitchModel={async (id) => {
        await controller.switchModel(id);
      }}
      onListFiles={(token) => controller.files(token)}
      onPickAttachment={() => controller.pickAttachment()}
    />
  );
}
