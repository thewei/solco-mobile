// [INPUT]: a stable id and a display name (an Assistant).
// [OUTPUT]: Avatar — the round first-letter tile with desktop-parity palette.
// [POS]: The one identity mark of Assistants on the phone. Colour follows the stable id with
//        the desktop's own palette, so one Assistant looks the same on both clients and a rename
//        never recolours it. Size and shape live here only.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { Text, YStack } from 'tamagui';

import { colors } from '@/theme/tokens';

const TONES = ['#0a84ff', '#30d158', '#ff9f0a', '#ff453a', '#ff375f', '#bf5af2', '#40c8e0', '#5e5ce6'] as const;

/** fnv32a over the stable id — the same palette index the desktop's Go avatar uses. */
export function avatarTone(id: string): string {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(id)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return TONES[h % TONES.length] ?? TONES[0];
}

export function avatarInitial(name: string): string {
  const t = name.trim();
  const m = t.match(/[\p{L}\p{N}]/u);
  if (m) return m[0].toUpperCase();
  return [...t].find((c) => c.trim() !== '') ?? '?';
}

export function Avatar({ id, name, size = 40 }: { id: string; name: string; size?: number }) {
  return (
    <YStack width={size} height={size} borderRadius={size / 2} alignItems="center" justifyContent="center" backgroundColor={avatarTone(id)} flexShrink={0}>
      <Text color={colors.onAccent} fontSize={size * 0.46} fontWeight="700">{avatarInitial(name)}</Text>
    </YStack>
  );
}
