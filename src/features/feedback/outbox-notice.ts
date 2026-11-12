// [INPUT]: what a flush of the Feedback outbox did: how many answers the Host took, how many it refused.
// [OUTPUT]: outboxNotices(delivered, refused) → the local notifications to raise (none when nothing happened).
// [POS]: the phone's wording of "the answer you left behind went out" / "could not go out", for the person who has left the
//        Feedback screen (the bridge raises them only then). Fixed sentences: no project, question or answer text; one
//        identifier per kind so a second flush replaces the first instead of stacking. A tap opens Feedback. Pure, tested.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import type { NotificationRequest } from '@/features/host/attention-delivery';

export const OUTBOX_NOTIFICATION_PREFIX = 'solco-feedback-outbox/';

const route = JSON.stringify({ pathname: '/feedback', params: {} });

export function outboxNotices(delivered: number, refused: number): NotificationRequest[] {
  const out: NotificationRequest[] = [];
  if (delivered > 0) {
    out.push({
      identifier: `${OUTBOX_NOTIFICATION_PREFIX}sent`,
      title: 'Answer sent',
      body: delivered === 1 ? 'Your answer reached your Mac.' : `${delivered} answers reached your Mac.`,
      data: { route },
    });
  }
  if (refused > 0) {
    out.push({
      identifier: `${OUTBOX_NOTIFICATION_PREFIX}unsent`,
      title: 'Answer not sent',
      body: refused === 1 ? 'Your Mac refused a queued answer (the question was closed). Open Feedback to see it.' : `Your Mac refused ${refused} queued answers. Open Feedback to see them.`,
      data: { route },
    });
  }
  return out;
}
