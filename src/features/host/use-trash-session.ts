// [INPUT]: the paired HostClientV3 (`trashSession` / `restoreSession`, `capabilities.sessionTrash`), the caller's toast and the sessions caches.
// [OUTPUT]: useTrashSession — `{ served, trash(row) }`: move one ended session to the Mac's Trash with an Undo toast.
// [POS]: The Chats row sheet's Move to Trash (the Sessions tab keeps its own batch/Trash view). The move is the desktop's reversible Trash;
//        the Mac applies its own refusals (a running or just-written session never moves) and the phone only words them.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';

import type { SessionRow } from '@/contracts/host-v3';
import { useHostInstance } from '@/features/host/queries-v3';
import { sessionTitle, trashFailureMessage } from '@/features/host/sessions-model';
import { useHostV3 } from '@/lib/host-v3-provider';

type Show = (text: string, action?: { label: string; onPress: () => void }) => void;

export function useTrashSession(show: Show) {
  const { client } = useHostV3();
  const { bootstrap } = useHostInstance();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const served = bootstrap.data?.capabilities.sessionTrash === true;

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['v3', 'sessions'] });
    void queryClient.invalidateQueries({ queryKey: ['v3', 'sessions-trash'] });
  }, [queryClient]);

  const trash = useCallback(
    async (row: Pick<SessionRow, 'id' | 'title'>) => {
      if (!client || busy) return;
      setBusy(true);
      try {
        const { entry } = await client.trashSession(row.id);
        show(`Moved “${sessionTitle(row)}” to Trash`, {
          label: 'Undo',
          onPress: () => {
            void client.restoreSession(entry).then(refresh, (cause: unknown) => show(trashFailureMessage(cause)));
          },
        });
      } catch (cause) {
        show(trashFailureMessage(cause));
      } finally {
        setBusy(false);
        refresh();
      }
    },
    [client, busy, show, refresh],
  );

  return { served, busy, trash };
}
