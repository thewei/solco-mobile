// [INPUT]: the stored System / Light / Dark choice (`state/appearance-store`) and chat reading prefs (`state/chat-prefs-store`).
// [OUTPUT]: AppearanceScreen — the Settings → Appearance & Reading page: Theme choice plus Conversation outline (TOC) toggle.
// [POS]: The second-level home of appearance and reading preferences so Settings stays a clean navigation directory.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { ScrollView } from 'react-native';

import { ListRow, Section, SwitchRow } from '@/components/list-group';
import { Screen } from '@/components/screen';
import { APPEARANCE_LABEL, type Appearance } from '@/lib/appearance';
import { useAppearanceStore } from '@/state/appearance-store';
import { useChatPrefsStore } from '@/state/chat-prefs-store';
import { IconBookmark } from '@/theme/glyphs';

const CHOICES = ['system', 'light', 'dark'] as const satisfies readonly Appearance[];

export default function AppearanceScreen() {
  const appearance = useAppearanceStore((state) => state.appearance);
  const setAppearance = useAppearanceStore((state) => state.setAppearance);
  const { chatOutline, setChatOutline } = useChatPrefsStore();
  return (
    <Screen back title="Appearance & Reading">
      <ScrollView>
        <Section first title="Theme">
          {CHOICES.map((choice) => (
            <ListRow key={choice} label={APPEARANCE_LABEL[choice]} chevron={false} checked={appearance === choice} onPress={() => setAppearance(choice)} />
          ))}
        </Section>
        <Section title="Reading">
          <SwitchRow
            icon={IconBookmark}
            label="Conversation outline (TOC)"
            description="TOC tick rail beside messages"
            value={chatOutline}
            onValueChange={setChatOutline}
          />
        </Section>
      </ScrollView>
    </Screen>
  );
}
