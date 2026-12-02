// [INPUT]: the shared text waiting in the share store (from the system share sheet, see features/share), the Host's
//          tree (agents), launch kinds and chat capability.
// [OUTPUT]: ShareScreen — the destination picker: the text, the Mac's agents (Needs you / Working / Idle) and a one-tap
//           entry to `/compose` prefilled with the shared text.
// [POS]: "Share to Solco" lands here. Choosing a running agent opens its Chat with the text as the draft (the user reviews
//        and sends — nothing is sent for them); choosing "Start a new chat" opens `/compose` with the text prefilled.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScrollView, Text, YStack } from 'tamagui';

import { AgentGroups } from '@/components/agent-groups';
import { EmptyState } from '@/components/empty-state';
import { ListRow, Section } from '@/components/list-group';
import { Screen } from '@/components/screen';
import { ListSkeleton } from '@/components/skeletons';
import { paneRoute, summarize, type FlatPane } from '@/features/host/pane-model';
import { useHostInstance, useTreeV3 } from '@/features/host/queries-v3';
import { useHostV3 } from '@/lib/host-v3-provider';
import { useNow } from '@/lib/use-now';
import { useShareStore } from '@/state/share-store';
import { IconPlus, IconShare } from '@/theme/glyphs';
import { colors, radii, type as typeScale } from '@/theme/tokens';

export default function ShareScreen() {
  const router = useRouter();
  const now = useNow();
  const text = useShareStore((state) => state.text);
  const { connection } = useHostV3();
  const { bootstrap, instance } = useHostInstance();
  const tree = useTreeV3(instance);
  const hostName = connection?.name || bootstrap.data?.hostName || 'This computer';
  const chatServed = bootstrap.data?.capabilities.chat === true;
  const launchKinds = bootstrap.data?.capabilities.launch ? (bootstrap.data.launchKinds ?? []) : [];
  const workspaces = tree.data?.workspaces ?? [];
  const summary = summarize(workspaces);

  // The Chat route already carries the text as its draft; replace this page so Back returns to where the user came from.
  const sendTo = (pane: FlatPane['pane']) => {
    if (!instance || !text) return;
    const route = paneRoute(pane, instance, chatServed);
    router.replace(route.pathname === '/chat/[paneId]' ? { ...route, params: { ...route.params, draft: text } } : route);
    useShareStore.getState().clear(); // the Chat now owns the text as its draft
  };

  const startNew = () => {
    if (!instance || !text) return;
    router.replace({ pathname: '/compose', params: { instance, draft: text } });
    useShareStore.getState().clear();
  };

  return (
    <Screen back title="Share to Solco">
      <SafeAreaView style={{ flex: 1 }} edges={['bottom']}>
        {!text ? (
          <EmptyState icon={IconShare} title="Nothing to share" text="Share text or a link to Solco from another app." />
        ) : (
          <ScrollView flex={1} contentContainerStyle={{ paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
            <YStack marginHorizontal={14} marginTop="$3" padding="$3" backgroundColor={colors.surfaceRaised} borderRadius={radii.lg}>
              <Text color={colors.text} fontSize={typeScale.label.fontSize} lineHeight={20} numberOfLines={6} selectable>{text}</Text>
            </YStack>
            {instance && launchKinds.length > 0 ? (
              <Section title="New chat">
                <ListRow icon={IconPlus} label="Start a new chat with this text" onPress={startNew} />
              </Section>
            ) : null}
            <YStack paddingHorizontal={14}>
              {instance && chatServed ? (
                <>
                  <AgentGroups summary={summary} hostName={hostName} now={now} onOpen={sendTo} />
                  {summary.needsYou.length + summary.working.length + summary.idle.length === 0 && !tree.isLoading ? (
                    <Text color={colors.textMuted} fontSize={typeScale.label.fontSize} lineHeight={typeScale.label.lineHeight} paddingTop="$4">
                      No agent is running. Start a new chat above.
                    </Text>
                  ) : null}
                </>
              ) : null}
              {tree.isLoading || bootstrap.isLoading ? <YStack paddingTop="$4"><ListSkeleton rows={3} /></YStack> : null}
            </YStack>
          </ScrollView>
        )}
      </SafeAreaView>
    </Screen>
  );
}
