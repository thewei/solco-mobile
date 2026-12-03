import { describe, expect, it, vi } from 'vitest';

import type { HostClientV3 } from '@/lib/host-client-v3';
import { HostV3Error } from '@/lib/host-client-v3';

import type { ChatOps } from './chat-controller';
import { refusalText } from './refusals';
import { NOT_CONNECTED, opsThrough, paneChatOps, type PaneChatLocal } from './pane-chat-ops';

const local: PaneChatLocal = {
  openTerminal: vi.fn(),
  older: vi.fn(),
  canReview: () => false,
  review: vi.fn(),
  pickFile: vi.fn(async () => null),
  openMicrophoneSettings: vi.fn(),
};
const served = { queue: true, queueEdit: false, attach: true, voice: false };

function fakeClient(overrides: Partial<Record<keyof HostClientV3, unknown>> = {}): HostClientV3 {
  return {
    sendChat: vi.fn(async () => undefined),
    stopChat: vi.fn(async () => undefined),
    cancelQueued: vi.fn(async () => undefined),
    chatCatalog: vi.fn(async () => ({ commands: [], skills: [], models: [] })),
    chatFiles: vi.fn(async () => ['a.ts']),
    ...overrides,
  } as unknown as HostClientV3;
}

describe('paneChatOps', () => {
  it('sends on the pane, with the interrupt flag only when asked', async () => {
    const client = fakeClient();
    const ops = paneChatOps({ client, instance: 'i1', pane: 'p1', served }, local);
    await ops.send('hi', false);
    await ops.send('now', true);
    expect(client.sendChat).toHaveBeenNthCalledWith(1, 'i1', 'p1', { text: 'hi' });
    expect(client.sendChat).toHaveBeenNthCalledWith(2, 'i1', 'p1', { text: 'now', interrupt: true });
  });

  it('queues behind the running turn', async () => {
    const client = fakeClient();
    const ops = paneChatOps({ client, instance: 'i1', pane: 'p1', served }, local);
    await ops.queue('later');
    expect(client.sendChat).toHaveBeenCalledWith('i1', 'p1', { text: 'later', queue: true });
  });

  it('rejects with a sentence, not a TypeError, before a client or pane exists', async () => {
    const ops = paneChatOps({ client: null, instance: null, pane: null, served }, local);
    await expect(ops.send('x', false)).rejects.toThrow(NOT_CONNECTED);
    await expect(ops.queue('x')).rejects.toThrow('The agent has not started yet.');
    await expect(ops.files('@a')).resolves.toEqual([]);
  });

  it("maps a Host refusal to the page's sentence", async () => {
    const client = fakeClient({ stopChat: vi.fn(async () => Promise.reject(new HostV3Error('http', 'boom', { code: 'chat_busy' }))) });
    const ops = paneChatOps({ client, instance: 'i1', pane: 'p1', served }, local);
    await expect(ops.stop()).rejects.toThrow(refusalText('chat_busy', 'boom'));
  });

  it('reads capability flags and blocks queueing while a trust prompt holds the first message', () => {
    const open = paneChatOps({ client: fakeClient(), instance: 'i1', pane: 'p1', served }, local);
    expect([open.canQueue(), open.canEdit(), open.canAttach(), open.canVoice()]).toEqual([true, false, true, false]);
    const blocked = paneChatOps({ client: fakeClient(), instance: 'i1', pane: 'p1', served, queueBlocked: true }, local);
    expect(blocked.canQueue()).toBe(false);
    const noPane = paneChatOps({ client: fakeClient(), instance: 'i1', pane: null, served }, local);
    expect(noPane.canQueue()).toBe(false);
  });

  it('keeps the local half as given', () => {
    const ops = paneChatOps({ client: fakeClient(), instance: 'i1', pane: 'p1', served }, local);
    ops.openTerminal();
    expect(local.openTerminal).toHaveBeenCalled();
  });
});

describe('opsThrough', () => {
  it('calls whatever the ref holds at call time', async () => {
    const first = paneChatOps({ client: fakeClient(), instance: 'i1', pane: 'p1', served }, local);
    const ref: { current: ChatOps | null } = { current: first };
    const through = opsThrough(ref);
    expect(through.canQueue()).toBe(true);
    ref.current = paneChatOps({ client: fakeClient(), instance: 'i1', pane: null, served }, local);
    expect(through.canQueue()).toBe(false);
  });
});
