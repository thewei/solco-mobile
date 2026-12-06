import { describe, expect, it, vi } from 'vitest';

import type { SessionConversation } from '@/contracts/host-v3';
import { createNativeChatController } from '@/features/chat/chat-controller';
import { toChatViewModel } from '@/features/chat/chat-view-model';
import { asSessionHistory, nextSessionLimit, SESSION_PAGE, sessionChatId, sessionHistoryFrame, sessionHistoryOps } from '@/features/chat/session-history';

const conversation: SessionConversation = {
  sessionId: 'claude-code:19bd',
  provider: 'claude-code',
  model: 'm',
  hasOlder: true,
  working: true,
  turns: [{ user: true, text: 'Fix the parser' }, { user: false, narration: 'Done.', steps: [{ kind: 'narration', text: 'Done.' }] }],
};

describe('a past session on the Sessions history page', () => {
  it('renders as an idle transcript: turns kept, no streaming tail, earlier pages as the Mac says', () => {
    const frame = sessionHistoryFrame(conversation);
    expect(frame).toMatchObject({ t: 'chat', paneId: sessionChatId('claude-code:19bd'), agentStatus: 'idle' });
    expect(frame.state).not.toHaveProperty('working');
    expect(frame.state).not.toHaveProperty('sessionId');
    const page = asSessionHistory(toChatViewModel({ paneId: frame.paneId, seq: 1, frame }));
    expect(page).toMatchObject({ readOnly: true, hasOlder: true, features: { subagentDrawer: false } });
    expect(page.turns.map((turn) => turn.user)).toEqual([true, false]);
  });

  it('widens the window one page at a time', () => {
    expect(nextSessionLimit(undefined)).toBe(SESSION_PAGE * 2);
    expect(nextSessionLimit(SESSION_PAGE * 2)).toBe(SESSION_PAGE * 3);
  });

  it('cannot act: every verb refuses, nothing is offered, only Earlier messages is live', async () => {
    const onOlder = vi.fn();
    const ops = sessionHistoryOps(onOlder);
    await expect(ops.send('hi', false)).rejects.toThrow(/Continue it/);
    expect(ops.canQueue()).toBe(false);
    expect(ops.canAttach()).toBe(false);
    expect(ops.canVoice()).toBe(false);
    expect(ops.canReview()).toBe(false);
    const seen: boolean[] = [];
    const controller = createNativeChatController(sessionChatId('x'), ops, (state) => seen.push(state.turns.length > 0));
    controller.feed({ phase: 'live', frame: sessionHistoryFrame(conversation) });
    controller.older();
    expect(onOlder).toHaveBeenCalledTimes(1);
    expect(seen.at(-1)).toBe(true);
    controller.dispose();
  });
});
