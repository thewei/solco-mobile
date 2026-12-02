import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatCatalog, ChatFrame } from '@/contracts/host-v3';
import { createNativeChatController, ECHO_TTL_MS, type ChatOps } from './chat-controller';
import type { ChatViewModel } from './chat-view-model';

function makeOps(overrides: Partial<ChatOps> = {}): ChatOps {
  return {
    send: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    answer: vi.fn(async () => undefined),
    catalog: vi.fn(async (): Promise<ChatCatalog> => ({ commands: [], skills: [], models: [] })),
    openTerminal: vi.fn(),
    older: vi.fn(),
    files: vi.fn(async () => []),
    canReview: () => false,
    review: vi.fn(),
    canQueue: () => false,
    queue: vi.fn(async () => undefined),
    cancelQueued: vi.fn(async () => undefined),
    cancelQueuedItem: vi.fn(async () => undefined),
    canEdit: () => false,
    editQueuedItem: vi.fn(async () => undefined),
    moveQueuedItem: vi.fn(async () => undefined),
    subagent: vi.fn(async () => ({ subagent: { id: 'sub-1', provider: 'claude', status: 'running' as const, toolCalls: 0 }, turns: [] })),
    canAttach: () => false,
    pickFile: vi.fn(async () => null),
    uploadFile: vi.fn(async () => '/tmp/file.png'),
    canVoice: () => false,
    transcribe: vi.fn(async () => 'hello'),
    openMicrophoneSettings: vi.fn(),
    ...overrides,
  };
}

function makeFrame(overrides: Partial<ChatFrame> = {}): ChatFrame {
  return {
    t: 'chat',
    paneId: 'w1:p1',
    seq: 1,
    agentStatus: 'idle',
    state: {
      provider: 'claude',
      turns: [],
    },
    ...overrides,
  };
}

describe('createNativeChatController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends directly when ready, echoes user turn, and clears echo on transcript confirmation or TTL', async () => {
    const ops = makeOps();
    const updates: ChatViewModel[] = [];
    const ctrl = createNativeChatController('w1:p1', ops, (s) => updates.push(s));

    ctrl.feed({ phase: 'live', frame: makeFrame({ agentStatus: 'idle' }) });
    const afterSend = await ctrl.send('hi there');

    expect(ops.send).toHaveBeenCalledWith('hi there', false);
    expect(afterSend.echoPending).toBe(true);
    expect(afterSend.turns).toEqual([{ user: true, text: 'hi there' }]);

    // Confirmed by transcript
    ctrl.feed({
      phase: 'live',
      frame: makeFrame({
        seq: 2,
        state: { provider: 'claude', turns: [{ user: true, text: 'hi there' }] },
      }),
    });
    expect(ctrl.state().echoPending).toBeUndefined();
    expect(ctrl.state().turns).toEqual([{ user: true, text: 'hi there' }]);

    // TTL fallback clears unconfirmed echo
    await ctrl.send('second');
    expect(ctrl.state().echoPending).toBe(true);
    vi.advanceTimersByTime(ECHO_TTL_MS);
    expect(ctrl.state().echoPending).toBeUndefined();
    ctrl.dispose();
  });

  it('queues when working and supports optimistic edit, reorder, and cancel', async () => {
    const ops = makeOps({ canQueue: () => true, canEdit: () => true });
    const ctrl = createNativeChatController('w1:p1', ops, () => undefined);

    ctrl.feed({
      phase: 'live',
      frame: makeFrame({
        agentStatus: 'working',
        queued: {
          items: [
            { id: 'q1', text: 'first', state: 'queued' },
            { id: 'q2', text: 'second', state: 'queued' },
          ],
        },
      }),
    });

    await ctrl.send('third');
    expect(ops.queue).toHaveBeenCalledWith('third');

    const edited = await ctrl.editQueuedItem('q1', '  first updated  ');
    expect(ops.editQueuedItem).toHaveBeenCalledWith('q1', 'first updated');
    expect(edited.queuedItems?.map((i) => i.text)).toEqual(['first updated', 'second']);

    const reordered = await ctrl.reorderQueued('q2', 0);
    expect(ops.moveQueuedItem).toHaveBeenCalledWith('q2', 0);
    expect(reordered.queuedItems?.map((i) => i.id)).toEqual(['q2', 'q1']);

    const removed = await ctrl.cancelQueuedItem('q1');
    expect(ops.cancelQueuedItem).toHaveBeenCalledWith('q1');
    expect(removed.queuedItems?.map((i) => i.id)).toEqual(['q2']);
  });

  it('suppresses answered interaction until frame drops it, then allows re-ask', async () => {
    const ops = makeOps();
    const ctrl = createNativeChatController('w1:p1', ops, () => undefined);

    ctrl.feed({
      phase: 'live',
      frame: makeFrame({
        agentStatus: 'blocked',
        interaction: { id: 'ask-1', kind: 'question', prompt: 'Proceed?', options: ['Yes', 'No'] },
      }),
    });
    expect(ctrl.state().interactions).toHaveLength(1);

    const answered = await ctrl.answerInteraction('ask-1', 'Yes');
    expect(ops.answer).toHaveBeenCalledWith({ interactionId: 'ask-1', option: 'Yes' });
    expect(answered.interactions).toBeUndefined();

    // Same frame still carries ask-1 -> stays suppressed
    ctrl.feed({
      phase: 'live',
      frame: makeFrame({
        seq: 2,
        agentStatus: 'blocked',
        interaction: { id: 'ask-1', kind: 'question', prompt: 'Proceed?', options: ['Yes', 'No'] },
      }),
    });
    expect(ctrl.state().interactions).toBeUndefined();

    // Frame clears interaction, then re-asks with same id
    ctrl.feed({ phase: 'live', frame: makeFrame({ seq: 3, agentStatus: 'working' }) });
    ctrl.feed({
      phase: 'live',
      frame: makeFrame({
        seq: 4,
        agentStatus: 'blocked',
        interaction: { id: 'ask-1', kind: 'question', prompt: 'Proceed?', options: ['Yes', 'No'] },
      }),
    });
    expect(ctrl.state().interactions).toHaveLength(1);
  });

  it('handles switchModel in live vs draft mode and rejects invalid models', async () => {
    const switchDraft = vi.fn(async () => undefined);
    const ops = makeOps({
      catalog: async () => ({
        commands: [],
        skills: [],
        models: [{ id: 'sonnet' }],
        modelVerb: '/model ',
      }),
      switchModel: switchDraft,
    });
    const ctrl = createNativeChatController('w1:p1', ops, () => undefined);

    await expect(ctrl.switchModel('bad\nmodel')).rejects.toThrow('Invalid model.');

    ctrl.feed({ phase: 'none', frame: null, draft: true });
    await ctrl.switchModel('sonnet');
    expect(switchDraft).toHaveBeenCalledWith('sonnet');

    ctrl.feed({ phase: 'live', frame: makeFrame(), draft: false });
    await ctrl.switchModel('sonnet');
    expect(ops.send).toHaveBeenCalledWith('/model sonnet', false);
  });
});
