// [INPUT]: Tamagui's YStack and the `quick` spring from the shared config.
// [OUTPUT]: Tap — a pressable surface that gives under the finger (scale + a touch of fade) and springs back; pressStyle — the same
//           give for a plain RN Pressable whose style is already an array (the composer toolbar).
// [POS]: The one press feel for rows, cards and chips; replaces TouchableOpacity (a bare opacity dip) so every
//        tappable thing answers the same way. Reduced-motion users keep the opacity change (Tamagui's
//        animation driver honours the system setting).
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import type { PressableStateCallbackType, StyleProp, ViewStyle } from 'react-native';
import { styled, YStack } from 'tamagui';

import { motion } from '@/theme/tokens';

export const Tap = styled(YStack, {
  transition: 'quick',
  pressStyle: { scale: motion.press, opacity: 0.88 },
});

const PRESSED: ViewStyle = { transform: [{ scale: motion.press }], opacity: 0.88 };

/** Pressable's `style` that adds Tap's press give (scale + fade, same tokens) to `base`; for places that cannot take a Tamagui view. */
export function pressStyle(...base: StyleProp<ViewStyle>[]) {
  return ({ pressed }: PressableStateCallbackType): StyleProp<ViewStyle> => [...base, pressed ? PRESSED : null];
}
