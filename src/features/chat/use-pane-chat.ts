// [INPUT]: an instance and the live agent pane to talk to, the pane's agent status from the tree, and the screen-local half of ChatOps.
// [OUTPUT]: usePaneChat — the Chat controller of one pane and its latest ChatViewModel (null until the first state), fed by the pane's
//           chat stream; disposed when the pane changes or the screen goes.
// [POS]: What the Terminal page needs to show the Chat composer over an agent's TUI: the same controller the Chat page builds
//        (createNativeChatController + paneChatOps), minus the launch / Assistant / history paths a Chat page owns. A second chat
//        socket opens on the pane only while this hook has a pane.
// [PROTOCOL]: 变更时更新此头部，然后检查 ../CLAUDE.md
import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { useChatStream, useHostInstance } from '@/features/host/queries-v3';
import { useHostV3 } from '@/lib/host-v3-provider';

import { createNativeChatController, type ChatOps, type NativeChatController } from './chat-controller';
import type { ChatViewModel } from './chat-view-model';
import { opsThrough, paneChatOps, type PaneChatLocal } from './pane-chat-ops';

// A composer reads the newest turns only; the Terminal page is not a transcript.
const PAGE_LIMIT = 15;

export function usePaneChat(
  instance: string,
  pane: string | null,
  agentStatus: string | undefined,
  local: PaneChatLocal,
): { state: ChatViewModel | null; controller: NativeChatController } {
  const { client } = useHostV3();
  const { bootstrap } = useHostInstance();
  const caps = bootstrap.data?.capabilities;
  const { phase, frame } = useChatStream(instance || null, pane, PAGE_LIMIT);
  const [state, setState] = useState<ChatViewModel | null>(null);

  const opsRef = useRef<ChatOps | null>(null);
  opsRef.current = paneChatOps(
    {
      client,
      instance: instance || null,
      pane,
      served: {
        queue: caps?.queue === true,
        queueEdit: caps?.queueEdit === true,
        attach: caps?.attachments === true,
        voice: caps?.voice === true && Platform.OS !== 'web',
      },
    },
    local,
  );
  const controller = useMemo(() => createNativeChatController(pane ?? '', opsThrough(opsRef), setState), [pane]);
  useEffect(() => () => controller.dispose(), [controller]);
  useEffect(() => {
    controller.feed({ phase: pane ? phase : 'none', frame, ...(agentStatus ? { fallbackStatus: agentStatus } : {}) });
  }, [controller, phase, frame, pane, agentStatus]);
  return { state, controller };
}
