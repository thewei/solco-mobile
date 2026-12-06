// [INPUT]: the sticky Ctrl/Alt state and a press callback from the terminal screen.
// [OUTPUT]: TerminalKeyRow — the terminal's one horizontally scrollable key row (Esc Tab Ctrl Alt ^C arrows Home End PgUp PgDn, an Fn page with F1-F12, shell symbols and, in a takeover, a Mouse toggle), plus a chevron that pages the row while keys are still off-screen.
// [POS]: In a plain shell it fills the page's one bar row while the Keys side of the toggle is chosen; over an agent pane's Chat composer it is
//        always visible, with its own pinned Compose/Direct toggle (2026-11-07: the library's own Android row is hidden so there is a single row).
//        A key fires when the finger lifts (a swipe that scrolls the row never types anything: the ScrollView takes the
//        touch and the press is cancelled); a held arrow/paging key fires once after HOLD_MS and then repeats.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Text } from 'tamagui';

import { Icon } from '@/components/icon';
import { Fade } from '@/components/motion';
import { FN_ROW, isRepeatKey, KEY_ROW, type KeyDef, type ModState } from '@/lib/terminal-keys';
import { IconChevronRight } from '@/theme/glyphs';
import { colors, metrics, motion, type as typeScale } from '@/theme/tokens';

// A held repeat key types its first character this long after the finger lands; a quick tap types it on lift instead.
const HOLD_MS = 140;
const REPEAT_DELAY_MS = 380;
const REPEAT_EVERY_MS = 70;
const ARROW_WIDTH = 40;

export function TerminalKeyRow({
  ctrlState,
  altState,
  onToggleMod,
  onKey,
  onPaste,
  mouse,
  mode,
}: {
  ctrlState: ModState;
  altState: ModState;
  onToggleMod: (mod: 'ctrl' | 'alt') => void;
  onKey: (id: string) => void;
  /** Optional one-tap clipboard paste directly into the terminal. */
  onPaste?: () => void;
  /** Takeover only: a ‘Mouse’ key that turns one-finger drags into mouse drags (armed = on). */
  mouse?: { armed: boolean; onToggle: () => void };
  /** Pinned right-side Compose / Direct input mode toggle (always reachable without scrolling). */
  mode?: { direct: boolean; onToggle: () => void };
}) {
  const [fn, setFn] = useState(false);
  // The row scrolls, but a key is the same colour as the bar, so a half-hidden key shows nothing: a chevron at the right
  // end says there is more, and pages the row when pressed (2026-12-03: the arrow keys sat unseen off-screen).
  const [more, setMore] = useState(false);
  const rowRef = useRef<ScrollView>(null);
  const scrollPos = useRef({ x: 0, view: 0, content: 0 });
  const measure = () => {
    const m = scrollPos.current;
    setMore(m.content > 0 && m.x + m.view < m.content - 4);
  };
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollPos.current.x = e.nativeEvent.contentOffset.x;
    scrollPos.current.view = e.nativeEvent.layoutMeasurement.width;
    scrollPos.current.content = e.nativeEvent.contentSize.width;
    measure();
  };
  const onLayout = (e: LayoutChangeEvent) => {
    scrollPos.current.view = e.nativeEvent.layout.width;
    measure();
  };
  const press = useRef(onKey);
  press.current = onKey;
  const delay = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const every = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  const stop = () => {
    clearTimeout(delay.current);
    clearInterval(every.current);
  };
  useEffect(() => stop, []);

  // Set once a held key has typed its first character, so the lift does not type it again.
  const heldFired = useRef(false);

  const down = (key: KeyDef) => {
    stop();
    heldFired.current = false;
    if (key.kind === 'mod' || key.kind === 'toggle' || !isRepeatKey(key.id)) return;
    delay.current = setTimeout(() => {
      heldFired.current = true;
      press.current(key.id);
      delay.current = setTimeout(() => {
        every.current = setInterval(() => press.current(key.id), REPEAT_EVERY_MS);
      }, REPEAT_DELAY_MS);
    }, HOLD_MS);
  };

  const lift = (key: KeyDef) => {
    stop();
    if (key.kind === 'toggle') setFn((on) => !on);
    else if (key.kind === 'mod') onToggleMod(key.id as 'ctrl' | 'alt');
    else if (!heldFired.current) press.current(key.id);
    heldFired.current = false;
  };

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <ScrollView
        ref={rowRef}
        horizontal
        style={{ flex: 1 }}
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        scrollEventThrottle={32}
        onScroll={onScroll}
        onLayout={onLayout}
        onContentSizeChange={(w) => {
          scrollPos.current.content = w;
          measure();
        }}
        contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
        {(fn ? FN_ROW : KEY_ROW).map((key) => {
          const modState: ModState = key.id === 'ctrl' ? ctrlState : key.id === 'alt' ? altState : 'off';
          const armed = modState !== 'off';
          const locked = modState === 'locked';
          return (
            <Pressable
              key={key.id}
              accessibilityRole="button"
              accessibilityLabel={locked ? `Key ${key.id} locked` : `Key ${key.id}`}
              accessibilityState={key.kind === 'mod' ? { selected: armed } : undefined}
              onPressIn={() => down(key)}
              onPress={() => lift(key)}
              onPressOut={stop}
              style={({ pressed }) => ({
                // An arrow is one glyph: a narrower key lets more of the row fit before the scroll edge.
                minWidth: key.label.length === 1 && key.kind === 'named' ? ARROW_WIDTH : metrics.touch,
                height: metrics.touch,
                paddingHorizontal: 10,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 12,
                // A key gives under the finger: the one place a row of bare keys says "pressed".
                transform: [{ scale: pressed ? motion.press : 1 }],
                backgroundColor: locked ? colors.accent : armed ? colors.accentSoft : pressed ? colors.navIndicator : colors.surfaceRaised,
              })}>
              <Text color={locked ? colors.onAccent : armed ? colors.accentText : key.kind === 'toggle' ? colors.textMuted : colors.text} fontSize={typeScale.small.fontSize} lineHeight={18} fontWeight="500">
                {locked ? `${key.label}•` : key.label}
              </Text>
            </Pressable>
          );
        })}
        {onPaste && !fn ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Paste clipboard"
            onPress={onPaste}
            style={({ pressed }) => ({
              minWidth: metrics.touch,
              height: metrics.touch,
              paddingHorizontal: 10,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 12,
              backgroundColor: pressed ? colors.navIndicator : colors.surfaceRaised,
            })}>
            <Text color={colors.text} fontSize={typeScale.small.fontSize} lineHeight={18} fontWeight="500">
              Paste
            </Text>
          </Pressable>
        ) : null}
        {mouse && !fn ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Key mouse"
            accessibilityState={{ selected: mouse.armed }}
            onPress={mouse.onToggle}
            style={({ pressed }) => ({
              minWidth: metrics.touch,
              height: metrics.touch,
              paddingHorizontal: 10,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 12,
              backgroundColor: mouse.armed ? colors.accentSoft : pressed ? colors.navIndicator : colors.surfaceRaised,
            })}>
            <Text color={mouse.armed ? colors.accentText : colors.text} fontSize={typeScale.small.fontSize} lineHeight={18} fontWeight="500">
              Mouse
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>
      {more ? (
        <Fade>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Show more keys"
            hitSlop={6}
            onPress={() => rowRef.current?.scrollTo({ x: scrollPos.current.x + scrollPos.current.view * 0.8, animated: true })}
            style={({ pressed }) => ({ width: 24, height: metrics.touch, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: pressed ? colors.navIndicator : 'transparent' })}>
            <Icon as={IconChevronRight} size="sm" tone="muted" />
          </Pressable>
        </Fade>
      ) : null}
      {mode ? (
        <>
          <View style={{ width: 1, height: 22, backgroundColor: colors.border }} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={mode.direct ? 'Switch to Compose mode' : 'Switch to Direct mode'}
            accessibilityState={{ selected: mode.direct }}
            onPress={mode.onToggle}
            style={({ pressed }) => ({
              minWidth: metrics.touch,
              height: metrics.touch,
              paddingHorizontal: 10,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 12,
              backgroundColor: mode.direct ? colors.accentSoft : pressed ? colors.navIndicator : colors.surfaceRaised,
            })}>
            <Text color={mode.direct ? colors.accentText : colors.text} fontSize={typeScale.small.fontSize} lineHeight={18} fontWeight="500">
              {mode.direct ? 'Compose' : 'Direct'}
            </Text>
          </Pressable>
        </>
      ) : null}
    </View>
  );
}
