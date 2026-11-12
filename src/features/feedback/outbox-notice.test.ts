import { describe, expect, it } from 'vitest';

import { outboxNotices } from './outbox-notice';

describe('outbox notices', () => {
  it('raises nothing when nothing happened', () => {
    expect(outboxNotices(0, 0)).toEqual([]);
  });

  it('words one delivery and many deliveries, with fixed sentences and one identifier per kind', () => {
    expect(outboxNotices(1, 0)).toMatchObject([{ identifier: 'solco-feedback-outbox/sent', body: 'Your answer reached your Mac.' }]);
    expect(outboxNotices(3, 0)[0]?.body).toBe('3 answers reached your Mac.');
  });

  it('reports a refusal apart from a delivery, and opens Feedback on a tap', () => {
    const both = outboxNotices(1, 2);
    expect(both.map((n) => n.identifier)).toEqual(['solco-feedback-outbox/sent', 'solco-feedback-outbox/unsent']);
    expect(both[1]?.body).toContain('2 queued answers');
    expect(JSON.parse(both[0]!.data.route as string)).toEqual({ pathname: '/feedback', params: {} });
  });
});
