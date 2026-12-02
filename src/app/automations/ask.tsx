// [INPUT]: the Mac's draft brief (`draftPrompt` of the Automations list) and the Host's launch kinds.
// [OUTPUT]: AutomationAskScreen — redirects to `/compose` prefilled with the desktop's automation drafting brief.
// [POS]: The desktop's ✦ Let an Agent Draft, handed to `/compose` so the user gets the full shared composer (with
//        slash commands, attachments and agent/workspace pickers). Nothing is sent without the user's Send.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { useEffect, useRef } from 'react';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text, YStack } from 'tamagui';

import { Screen } from '@/components/screen';
import { ListSkeleton } from '@/components/skeletons';
import { useHostAutomations, useHostInstance } from '@/features/host/queries-v3';
import { colors } from '@/theme/tokens';

export default function AutomationAskScreen() {
  const router = useRouter();
  const { bootstrap, instance } = useHostInstance();
  const list = useHostAutomations(true);
  const launchKinds = bootstrap.data?.capabilities.launch ? (bootstrap.data.launchKinds ?? []) : [];
  const brief = list.data?.draftPrompt;
  const redirected = useRef(false);

  const ready = !list.isLoading && !bootstrap.isLoading && Boolean(instance && launchKinds.length > 0 && brief);

  useEffect(() => {
    if (!ready || redirected.current || !instance || !brief) return;
    redirected.current = true;
    router.replace({
      pathname: '/compose',
      params: { instance, draft: `${brief}\n\nThe automation I want: ` },
    });
  }, [ready, instance, brief, router]);

  return (
    <Screen back title="Let an Agent Draft">
      <SafeAreaView style={{ flex: 1 }} edges={['bottom']}>
        {list.isLoading || bootstrap.isLoading || ready ? (
          <YStack flex={1} padding="$4"><ListSkeleton rows={3} /></YStack>
        ) : (
          <YStack flex={1} alignItems="center" justifyContent="center" padding="$6" gap="$2">
            <Text color={colors.text} fontSize={16} fontWeight="700">Not available</Text>
            <Text color={colors.textMuted} fontSize={13} textAlign="center" lineHeight={19}>
              Your computer can’t start an agent from here right now. Update Solco there, or ask an agent on the computer.
            </Text>
          </YStack>
        )}
      </SafeAreaView>
    </Screen>
  );
}
