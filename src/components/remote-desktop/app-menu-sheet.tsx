// [INPUT]: the shown app's menu bar (`RdMenuItem[]`, from the Mac's `window.menu`), whether this session may press, and two
//          callbacks (press a path, refresh).
// [OUTPUT]: AppMenuSheet — a bottom sheet that drills down the app's menus: the bar's menus first, a submenu on tap (a Back row
//           above it), a leaf presses and closes. Disabled items are dimmed and do nothing; a checked item shows a check; the
//           key equivalent sits at the row's end. A view-only session reads the menus but cannot press.
// [POS]: Remote Desktop window mode's "App menu" — the only way to reach File ▸ Save or Format ▸ Bold on a phone with no menu
//        bar. It keeps the path as a list of indices into the arrays it was given (separators included), which is exactly what the
//        Mac's `window.menu.invoke` names; titles are screen content and are only shown, never logged.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { Fragment, useEffect, useState } from 'react';
import { View } from 'react-native';
import { Text, XStack, YStack } from 'tamagui';

import { Icon } from '@/components/icon';
import { OptionSheet } from '@/components/option-sheet';
import { Tap } from '@/components/tap';
import type { RdMenuItem } from '@/contracts/host-v3';
import { menuAt } from '@/features/remote-desktop/menu';
import { IconCheck, IconChevronLeft, IconChevronRight } from '@/theme/glyphs';
import { colors, radii } from '@/theme/tokens';

export function AppMenuSheet({ visible, app, items, canPress, onPress, onRefresh, onClose }: { visible: boolean; app: string; items: RdMenuItem[] | null; canPress: boolean; onPress: (path: number[]) => void; onRefresh: () => void; onClose: () => void }) {
  const [path, setPath] = useState<number[]>([]);
  useEffect(() => {
    if (!visible) return;
    setPath([]);
    onRefresh();
    // refresh once per opening, not when the caller's callback changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);
  // the menu changed under the drill-down (a refresh with fewer items): fall back to the bar, and never press through a stale path
  const resolved = items ? menuAt(items, path) : null;
  useEffect(() => {
    if (items && path.length > 0 && !resolved) setPath([]);
  }, [items, path, resolved]);
  const here = resolved ? path : [];
  const level = resolved ?? (items ? menuAt(items, []) : null);
  const shown = level?.items ?? [];
  const title = level && level.titles.length ? level.titles[level.titles.length - 1]! : app;

  return (
    <OptionSheet visible={visible} title={title} subtitle={canPress ? undefined : 'View only — you can look at the menus but not press them.'} onClose={onClose}>
      <YStack paddingHorizontal="$4" gap="$1.5" paddingTop="$1">
        {here.length > 0 ? (
          <Tap role="button" accessibilityLabel="Back" onPress={() => setPath((p) => p.slice(0, -1))} flexDirection="row" alignItems="center" gap="$2" paddingVertical="$2.5" paddingHorizontal="$2">
            <Icon as={IconChevronLeft} tone="accent" />
            <Text color={colors.accentText} fontSize={15} fontWeight="600">Back</Text>
          </Tap>
        ) : null}
        {items === null ? (
          <Text color={colors.textMuted} fontSize={14} paddingVertical="$3" paddingHorizontal="$2">Reading the menu…</Text>
        ) : (
          <YStack borderRadius={radii.md} backgroundColor={colors.surfaceRaised} overflow="hidden">
            {shown.map((item, i) => (
              <Fragment key={i}>
                {item.separator ? (
                  <View style={{ height: 8, backgroundColor: colors.canvas }} />
                ) : (
                  <>
                    {i > 0 && !shown[i - 1]?.separator ? <YStack height={1} marginLeft="$3.5" backgroundColor={colors.border} /> : null}
                    <MenuRow
                      item={item}
                      canPress={canPress}
                      onPress={() => {
                        if (!item.enabled) return;
                        if (item.children) setPath([...here, i]);
                        else if (canPress) {
                          onPress([...here, i]);
                          onClose();
                        }
                      }}
                    />
                  </>
                )}
              </Fragment>
            ))}
          </YStack>
        )}
      </YStack>
    </OptionSheet>
  );
}

function MenuRow({ item, canPress, onPress }: { item: RdMenuItem; canPress: boolean; onPress: () => void }) {
  const submenu = item.children !== undefined;
  const dim = !item.enabled || (!canPress && !submenu);
  return (
    <Tap role="button" accessibilityLabel={item.title} accessibilityState={{ disabled: dim, checked: item.checked === true }} onPress={onPress} opacity={dim ? 0.45 : 1} paddingHorizontal="$3.5" paddingVertical="$3">
      <XStack alignItems="center" gap="$3">
        <View style={{ width: 18 }}>{item.checked ? <Icon as={IconCheck} tone="accent" /> : null}</View>
        <Text flex={1} color={colors.text} fontSize={15} fontWeight="500" numberOfLines={1}>{item.title}</Text>
        {item.shortcut ? <Text color={colors.textMuted} fontSize={13}>{item.shortcut}</Text> : null}
        {submenu ? <Icon as={IconChevronRight} tone="subtle" /> : null}
      </XStack>
    </Tap>
  );
}
