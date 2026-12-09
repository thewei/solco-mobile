import { describe, expect, it } from 'vitest';

import {
  bootstrapV3Schema,
  chatWireFrameSchema,
  errorBodyV3Schema,
  eventMessageSchema,
  treeV3Schema,
} from './host-v3';

describe('host-v3 protocol payload invariants', () => {
  it('rejects malformed host-v3 bootstrap, tree, event, chat, and error payloads', () => {
    expect(bootstrapV3Schema.safeParse(null).success).toBe(false);
    expect(bootstrapV3Schema.safeParse({}).success).toBe(false);
    expect(bootstrapV3Schema.safeParse({ version: 123 }).success).toBe(false);

    expect(treeV3Schema.safeParse(null).success).toBe(false);
    expect(treeV3Schema.safeParse({ workspaces: 'not-array' }).success).toBe(false);

    expect(eventMessageSchema.safeParse({ t: 'unknown_event_type' }).success).toBe(false);
    expect(eventMessageSchema.safeParse({}).success).toBe(false);

    expect(chatWireFrameSchema.safeParse({ t: 'chat_delta', seq: 'bad' }).success).toBe(false);
    expect(chatWireFrameSchema.safeParse({ t: 'invalid' }).success).toBe(false);

    expect(errorBodyV3Schema.safeParse({ code: 42 }).success).toBe(false);
  });
});
