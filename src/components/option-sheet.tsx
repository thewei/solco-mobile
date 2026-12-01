// [INPUT]: visibility, a title (+ an optional subtitle) and children (rows, fields, buttons).
// [OUTPUT]: OptionSheet — a Material 3 modal bottom sheet (designs/mobile-t3-redesign `.sheet`): a grabber, a 18 dp title,
//           a muted subtitle and the rows, on a 28 dp-cornered sheet over a dimmed scrim; tapping the scrim or the
//           system back closes it.
// [POS]: Every bottom sheet of the app (Sessions' row actions, the Chats pickers, the New chat folder / agent pickers,
//        Remote Desktop's controls, rename dialogs). A plain RN Modal: these lists are short and need no gestures.
//        Rows inside are ListRow (chevron off) so a sheet reads like the grouped lists.
//        The scrim is a full-screen layer *behind* the sheet, never a sibling box beside it: a box that only filled the
//        space above the sheet left the sheet's rounded corners showing the bright page through them — "the dim only
//        covers a rectangle" (2026-11-16).
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScrollView, Text } from 'tamagui';

import { KeyboardDock } from '@/components/keyboard-inset';
import { useBackHandler } from '@/lib/use-back-handler';
import { colors, radii, type as typeScale } from '@/theme/tokens';

/**
 * The sheet itself: the design's top corners, and `overflow` clips the rows to them (Android does not clip a child to
 * its parent's radius, so the scrolling rows squared the corners off). Read inside the component: `colors` follows the
 * active appearance and must not be captured in a module constant.
 */
const sheet = () => ({ backgroundColor: colors.menu, borderTopLeftRadius: radii.lg, borderTopRightRadius: radii.lg, maxHeight: '75%' as const, paddingTop: 8, paddingHorizontal: 8, overflow: 'hidden' as const });

export function OptionSheet({
  visible,
  title,
  subtitle,
  onClose,
  overlay = false,
  children,
}: {
  visible: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  /** Render in the screen's own window (via Screen.overlay) with KeyboardDock so form inputs stay above the keyboard on Android edge-to-edge & iOS. */
  overlay?: boolean;
  children: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  useBackHandler(overlay && visible, onClose);

  const body = (
    <>
      <View style={{ alignSelf: 'center', width: 32, height: 4, borderRadius: 2, marginTop: 4, marginBottom: 12, backgroundColor: colors.textMuted, opacity: 0.4 }} />
      <Text accessibilityRole="header" color={colors.text} fontSize={typeScale.title.fontSize} lineHeight={typeScale.title.lineHeight} fontWeight="500" paddingHorizontal={16} paddingBottom={4}>{title}</Text>
      {subtitle ? <Text color={colors.textMuted} fontSize={typeScale.label.fontSize} lineHeight={typeScale.label.lineHeight} paddingHorizontal={16} paddingBottom={12}>{subtitle}</Text> : <View style={{ height: 8 }} />}
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 16 }}>{children}</ScrollView>
    </>
  );

  if (overlay) {
    if (!visible) return null;
    return (
      <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]} onPress={onClose} accessibilityLabel="Close" />
        <KeyboardDock>
          <View style={[sheet(), { position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: insets.bottom }]}>
            {body}
          </View>
        </KeyboardDock>
      </View>
    );
  }

  return (
    // `navigationBarTranslucent` too (it needs `statusBarTranslucent`): the app runs edge-to-edge, and a modal whose
    // own window is not edge-to-edge paints its scrim only up to the navigation bar, leaving an opaque strip at the
    // bottom that reads as "the dim layer is wrong" (2026-11-16).
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.scrim }} onPress={onClose} accessibilityLabel="Close" />
        <SafeAreaView edges={['bottom']} style={sheet()}>
          {body}
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}