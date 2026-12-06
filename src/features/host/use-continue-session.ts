// [INPUT]: the paired HostClientV3 (`continueSession`, `capabilities.sessionContinue`), the shared tree/sessions caches and the router.
// [OUTPUT]: useContinueSession — `{ served, continuing, resume(target) }`: Continue one cataloged session in a new chat and open it.
// [POS]: The one Continue path of the phone: the Sessions list's row sheet and the history page's button share it, so both refuse, word
//        failures and navigate the same way. Continue is one Mac-side transaction (up to ~150 s): one at a time, the tap is the
//        confirmation, and the answer is the pane to open (an already running session is located, never started twice).
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';

import { launchRoute } from '@/features/host/launch-model';
import { useHostInstance } from '@/features/host/queries-v3';
import { continueFailureMessage } from '@/features/host/sessions-model';
import { useHostV3 } from '@/lib/host-v3-provider';

export function useContinueSession(onFailure: (message: string) => void, onStarted?: () => void) {
  const router = useRouter();
  const { client } = useHostV3();
  const { bootstrap, instance } = useHostInstance();
  const queryClient = useQueryClient();
  const [continuing, setContinuing] = useState<string | null>(null);
  const caps = bootstrap.data?.capabilities;
  const served = caps?.sessionContinue === true && instance !== null;
  const chatServed = caps?.chat === true;

  const resume = useCallback(
    async (target: { id: string; title: string }) => {
      if (!client || !instance || continuing) return;
      setContinuing(target.id);
      try {
        const reply = await client.continueSession(instance, target.id);
        void queryClient.invalidateQueries({ queryKey: ['v3', 'tree', instance] });
        void queryClient.invalidateQueries({ queryKey: ['v3', 'sessions'] });
        onStarted?.();
        router.push(launchRoute(reply, instance, target.title, chatServed));
      } catch (cause) {
        onStarted?.();
        onFailure(continueFailureMessage(cause));
      } finally {
        setContinuing(null);
      }
    },
    [client, instance, continuing, queryClient, router, chatServed, onFailure, onStarted],
  );

  return { served, continuing, resume };
}
