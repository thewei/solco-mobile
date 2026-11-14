import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

const { withoutPush } = createRequire(import.meta.url)('./with-ios-no-push-entitlement.js') as {
  withoutPush: (entitlements: Record<string, unknown>) => Record<string, unknown>;
};

describe('with-ios-no-push-entitlement', () => {
  it('drops aps-environment and keeps every other entitlement', () => {
    expect(withoutPush({ 'aps-environment': 'development', 'com.apple.developer.associated-domains': ['x'] })).toEqual({
      'com.apple.developer.associated-domains': ['x'],
    });
  });

  it('is idempotent and tolerates entitlements without push', () => {
    expect(withoutPush({})).toEqual({});
    expect(withoutPush(withoutPush({ 'aps-environment': 'production' }))).toEqual({});
  });
});
