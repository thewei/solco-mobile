// [INPUT]: the shown app's menu bar (`RdMenuItem[]`, from the Mac's `window.menu`), whether this session may press, and two
//          callbacks (press a path, refresh).
// [OUTPUT]: AppMenuSheet — a bottom sheet with instant recursive menu search (1-tap invoke with breadcrumb path) plus
//           drill-down navigation, breadcrumb context, checked state, key-equivalent pills, and light haptics.
//           Disabled items are dimmed and do nothing; a view-only session reads the menus but cannot press.
// [POS]: Remote Desktop window mode's "App menu" — the only way to reach File ▸ Save or Format ▸ Bold on a phone with no menu
//        bar. It keeps the path as a list of indices into the arrays it was given (separators included), which is exactly what the
//        Mac's `window.menu.invoke` names; titles are screen content and are only shown, never logged.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import * as Haptics from 'expo-haptics';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { Text, XStack, YStack } from 'tamagui';

import { Icon } from '@/components/icon';
import { OptionSheet } from '@/components/option-sheet';
import { SearchField } from '@/components/search-field';
import { Tap } from '@/components/tap';
import type { RdMenuItem } from '@/contracts/host-v3';
import { menuAt, searchMenuItems } from '@/features/remote-desktop/menu';
import { IconCheck, IconChevronLeft, IconChevronRight } from '@/theme/glyphs';
import { colors, radii } from '@/theme/tokens';

const tick = () => void Haptics.selectionAsync().catch(() => {});

export function AppMenuSheet({ visible, app, items, canPress, onPress, onRefresh, onClose }: { visible: boolean; app: string; items: RdMenuItem[] | null; canPress: boolean; onPress: (path: number[]) => void; onRefresh: () => void; onClose: () => void }) {
  const [path, setPath] = useState<number[]>([]);
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!visible) return;
    setPath([]);
    setQuery('');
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
  const breadcrumb = level && level.titles.length > 1 ? level.titles.slice(0, -1).join(' › ') : null;

  const searching = query.trim().length > 0;
  const hits = useMemo(() => (searching && items ? searchMenuItems(items, query) : []), [searching, items, query]);

  return (
    <OptionSheet visible={visible} title={searching ? app : title} subtitle={canPress ? undefined : 'View only — you can look at the menus but not press them.'} onClose={onClose}>
      <YStack paddingHorizontal="$4" gap="$2" paddingTop="$1">
        {items && items.length > 0 ? (
          <SearchField value={query} onChangeText={setQuery} placeholder={`Search ${app} menu…`} autoFocus={false} />
        ) : null}

        {!searching && here.length > 0 ? (
          <XStack alignItems="center" justifyContent="space-between" gap="$2">
            <Tap
              role="button"
              accessibilityLabel="Back"
              onPress={() => {
                tick();
                setPath((p) => p.slice(0, -1));
              }}
              flexDirection="row"
              alignItems="center"
              gap="$1.5"
              paddingVertical="$2"
              paddingHorizontal="$1">
              <Icon as={IconChevronLeft} tone="accent" />
              <Text color={colors.accentText} fontSize={15} fontWeight="600">
                {here.length === 1 ? app : level?.titles[level.titles.length - 2] ?? 'Back'}
              </Text>
            </Tap>
            {breadcrumb ? (
              <Text color={colors.textSubtle} fontSize={12} numberOfLines={1} flexShrink={1}>
                {breadcrumb}
              </Text>
            ) : null}
          </XStack>
        ) : null}

        {items === null ? (
          <Text color={colors.textMuted} fontSize={14} paddingVertical="$3" paddingHorizontal="$2">Reading the menu…</Text>
        ) : searching ? (
          hits.length === 0 ? (
            <Text color={colors.textMuted} fontSize={14} paddingVertical="$3" paddingHorizontal="$2">No matching menu items.</Text>
          ) : (
            <YStack borderRadius={radii.md} backgroundColor={colors.surfaceRaised} overflow="hidden">
              {hits.map((hit, i) => (
                <Fragment key={hit.path.join('.')}>
                  {i > 0 ? <YStack height={1} marginLeft="$3.5" backgroundColor={colors.border} /> : null}
                  <MenuRow
                    item={hit.item}
                    trail={hit.trail.join(' › ')}
                    canPress={canPress}
                    onPress={() => {
                      if (!canPress) return;
                      tick();
                      onPress(hit.path);
                      onClose();
                    }}
                  />
                </Fragment>
              ))}
            </YStack>
          )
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
                        if (item.children) {
                          tick();
                          setPath([...here, i]);
                        } else if (canPress) {
                          tick();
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

function MenuRow({ item, trail, canPress, onPress }: { item: RdMenuItem; trail?: string; canPress: boolean; onPress: () => void }) {
  const submenu = item.children !== undefined;
  const dim = !item.enabled || (!canPress && !submenu);
  return (
    <Tap role="button" accessibilityLabel={trail ? `${item.title}, ${trail}` : item.title} accessibilityState={{ disabled: dim, checked: item.checked === true }} onPress={onPress} opacity={dim ? 0.45 : 1} paddingHorizontal="$3.5" paddingVertical="$3">
      <XStack alignItems="center" gap="$3">
        <View style={{ width: 18 }}>{item.checked ? <Icon as={IconCheck} tone="accent" /> : null}</View>
        <YStack flex={1} minWidth={0} gap={1}>
          <Text color={colors.text} fontSize={15} fontWeight="500" numberOfLines={1}>{item.title}</Text>
          {trail ? <Text color={colors.textSubtle} fontSize={12} numberOfLines={1}>{trail}</Text> : null}
        </YStack>
        {item.shortcut ? (
          <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: radii.sm, backgroundColor: colors.canvas }}>
            <Text color={colors.textMuted} fontSize={12} fontWeight="600">{item.shortcut}</Text>
          </View>
        ) : null}
        {submenu ? <Icon as={IconChevronRight} tone="subtle" /> : null}
      </XStack>
    </Tap>
  );
}
