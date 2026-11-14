/**
 * [INPUT]: Expo SDK 54's generated iOS entitlements (expo-notifications adds `aps-environment`).
 * [OUTPUT]: the same entitlements without `aps-environment`.
 * [POS]: iOS builds are signed with a free Personal Team, which cannot carry the Push Notifications capability
 *        (Xcode refuses to sign: "Personal development teams do not support the Push Notifications capability").
 *        System push is Android-only in the app (see `background-bridge.tsx`), so nothing on iOS uses APNs.
 *        Local notifications do not need the entitlement. Remove once iOS gets a paid team and a push path.
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
const { withEntitlementsPlist } = require('expo/config-plugins');

function withoutPush(entitlements) {
  const { 'aps-environment': _removed, ...rest } = entitlements;
  return rest;
}

module.exports = (config) =>
  withEntitlementsPlist(config, (mod) => {
    mod.modResults = withoutPush(mod.modResults);
    return mod;
  });
module.exports.withoutPush = withoutPush;
