// [INPUT]: an RdSession's Sender.
// [OUTPUT]: ComposeBar (Unicode text, IME, dictation, and 1-tap phone clipboard paste sent as `text.insert`;
//           ⏎ and ⌫ for keys text cannot carry, with tactile haptics).
// [POS]: The phone's text keyboard for the Mac. Characters travel as text, never as physical keys, so Chinese
//        IME, emoji and the soft keyboard's own voice dictation work unchanged. Physical keys, chords and
//        modifiers are the VirtualKeyboard's (virtual-keyboard.tsx).
// [PROTOCOL]: 变更时更新此头部
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useCallback, useState } from 'react';
import { TextInput } from 'react-native';
import { XStack } from 'tamagui';

import { Icon } from '@/components/icon';
import { Tap } from '@/components/tap';
import type { Sender } from '@/features/remote-desktop/protocol';
import { IconBackspace, IconCopy, IconCornerDownLeft, IconSend } from '@/theme/glyphs';
import { colors, radii } from '@/theme/tokens';

const tick = () => void Haptics.selectionAsync().catch(() => {});
const impact = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

export function ComposeBar({ send }: { send: Sender }) {
  const [text, setText] = useState('');
  const submit = useCallback(() => {
    if (text) {
      impact();
      send.textInsert(text);
      setText('');
    } else {
      tick();
      send.tapKey('Enter');
    }
  }, [send, text]);

  const pasteFromPhone = useCallback(async () => {
    try {
      const clip = await Clipboard.getStringAsync();
      if (!clip) return;
      impact();
      send.textInsert(clip);
    } catch {
      // Clipboard read denied or unavailable — fail silently.
    }
  }, [send]);

  return (
    <XStack alignItems="flex-end" gap="$1.5" padding="$2" backgroundColor={colors.surface} borderTopWidth={1} borderTopColor={colors.border}>
      <TextInput
        value={text}
        onChangeText={setText}
        multiline
        autoFocus
        placeholder="Type or dictate, then send to the Mac"
        placeholderTextColor={colors.textSubtle}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="send"
        submitBehavior="submit"
        onSubmitEditing={submit}
        onKeyPress={(e) => {
          // an empty field has no character to delete — the key goes to the Mac instead
          if (e.nativeEvent.key === 'Backspace' && text === '') send.tapKey('Backspace');
        }}
        style={{ flex: 1, maxHeight: 110, minHeight: 40, color: colors.text, backgroundColor: colors.surfaceRaised, borderRadius: radii.md, paddingHorizontal: 12, paddingVertical: 8, fontSize: 15 }}
      />
      <Tap role="button" accessibilityLabel="Paste phone clipboard to Mac" onPress={() => void pasteFromPhone()} width={38} height={40} borderRadius={radii.md} alignItems="center" justifyContent="center">
        <Icon as={IconCopy} size="sm" tone="muted" />
      </Tap>
      <Tap role="button" accessibilityLabel="Backspace" onPress={() => (tick(), send.tapKey('Backspace'))} width={38} height={40} borderRadius={radii.md} alignItems="center" justifyContent="center">
        <Icon as={IconBackspace} tone="muted" />
      </Tap>
      <Tap role="button" accessibilityLabel="Return" onPress={() => (tick(), send.tapKey('Enter'))} width={38} height={40} borderRadius={radii.md} alignItems="center" justifyContent="center">
        <Icon as={IconCornerDownLeft} tone="muted" />
      </Tap>
      <Tap role="button" accessibilityLabel="Send text" onPress={submit} width={40} height={40} borderRadius={20} alignItems="center" justifyContent="center" backgroundColor={text ? colors.accent : colors.surfaceRaised}>
        <Icon as={IconSend} tone={text ? 'onAccent' : 'muted'} />
      </Tap>
    </XStack>
  );
}
