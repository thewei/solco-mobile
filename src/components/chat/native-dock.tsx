// [INPUT]: ChatViewModel, composerFocused flag, and typed controller callbacks (answer, queue edit/move/cancel, openTerminal, review).
// [OUTPUT]: NativeChatDock — dock stack rendered directly above the composer: outcome line, Tasks tray,
//           Question/Permission/Picker card, Blocked card, Queued message stack, Changed files pill, and Working line.
// [POS]: Native replacement for solco/frontend dock.tsx + queue-card.tsx on mobile.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Icon } from '@/components/icon';
import { PillButton } from '@/components/pill-button';
import type { ChatViewInteraction, ChatViewModel } from '@/features/chat/chat-view-model';
import {
  IconAlertCircle,
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCircle,
  IconCircleCheck,
  IconFileDiff,
  IconPencil,
  IconTerminal2,
  IconX,
} from '@/theme/glyphs';
import { colors, radii, type as typeScale } from '@/theme/tokens';

export interface NativeChatDockProps {
  state: ChatViewModel;
  composerFocused: boolean;
  onAnswer: (interactionId: string, option: string) => Promise<void>;
  onAnswerMulti: (interactionId: string, options: readonly string[]) => Promise<void>;
  onAnswerText: (interactionId: string, option: string, text: string) => Promise<void>;
  onCancelQueued: () => Promise<void>;
  onCancelQueuedItem: (id: string) => Promise<void>;
  onEditQueuedItem: (id: string, text: string) => Promise<void>;
  onReorderQueued: (id: string, to: number) => Promise<void>;
  onCutInQueued: (id: string, text: string) => Promise<void>;
  onOpenTerminal: () => void;
  onReviewChanges: (path?: string) => void;
}

function InteractionCard({
  card,
  onAnswer,
  onAnswerMulti,
  onAnswerText,
}: {
  card: ChatViewInteraction;
  onAnswer: (id: string, option: string) => Promise<void>;
  onAnswerMulti: (id: string, options: readonly string[]) => Promise<void>;
  onAnswerText: (id: string, option: string, text: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [textOption, setTextOption] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSelected([]);
    setTextOption(null);
    setTyped('');
    setError(null);
  }, [card.id]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleMulti = (opt: string) => {
    setSelected((prev) => (prev.includes(opt) ? prev.filter((x) => x !== opt) : [...prev, opt]));
  };

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: colors.surface, borderColor: colors.borderStrong, borderRadius: radii.md },
      ]}>
      <View style={styles.cardHeader}>
        <Text style={{ color: colors.text, fontSize: typeScale.small.fontSize, fontWeight: '600', flex: 1 }}>
          {card.header || (card.kind === 'permission' ? 'Permission required' : 'Question')}
        </Text>
        {card.progress ? (
          <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>
            Question {card.progress}
          </Text>
        ) : null}
      </View>

      {card.prompt ? (
        <Text style={{ color: colors.text, fontSize: typeScale.small.fontSize, lineHeight: 20 }}>
          {card.prompt}
        </Text>
      ) : null}

      {error ? (
        <Text style={{ color: colors.danger, fontSize: typeScale.micro.fontSize }}>
          Answer not delivered: {error}
        </Text>
      ) : null}

      {textOption ? (
        <View style={{ gap: 8 }}>
          <TextInput
            value={typed}
            onChangeText={setTyped}
            placeholder={textOption}
            placeholderTextColor={colors.textSubtle}
            style={[
              styles.inlineInput,
              {
                color: colors.text,
                backgroundColor: colors.surfaceRaised,
                borderColor: colors.border,
                borderRadius: radii.sm,
              },
            ]}
          />
          <View style={styles.rowActions}>
            <PillButton label="Cancel" tone="soft" compact onPress={() => setTextOption(null)} disabled={busy} />
            <PillButton
              label="Send"
              tone="primary"
              compact
              disabled={busy || !typed.trim()}
              onPress={() => void run(() => onAnswerText(card.id, textOption, typed.trim()))}
            />
          </View>
        </View>
      ) : (
        <View style={styles.optionList}>
          {card.options.map((opt, idx) => {
            const desc = card.descriptions?.[idx];
            const isChecked = selected.includes(opt);
            const looksLikeWriteIn = /type your own|write-in|other\b/i.test(opt);
            return (
              <Pressable
                key={`${opt}-${idx}`}
                disabled={busy}
                onPress={() => {
                  if (card.multi) {
                    toggleMulti(opt);
                  } else if (looksLikeWriteIn) {
                    setTextOption(opt);
                  } else {
                    void run(() => onAnswer(card.id, opt));
                  }
                }}
                style={[
                  styles.optionRow,
                  {
                    backgroundColor: isChecked ? colors.accentSoft : colors.surfaceRaised,
                    borderColor: isChecked ? colors.accent : colors.border,
                    borderRadius: radii.sm,
                  },
                ]}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: isChecked ? colors.accentText : colors.text, fontSize: typeScale.small.fontSize, fontWeight: '500' }}>
                    {opt}
                  </Text>
                  {desc ? (
                    <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>
                      {desc}
                    </Text>
                  ) : null}
                </View>
                {card.multi ? (
                  <Icon as={isChecked ? IconCircleCheck : IconCircle} size="sm" tone={isChecked ? 'accent' : 'muted'} />
                ) : null}
              </Pressable>
            );
          })}
          {card.multi ? (
            <View style={styles.rowActions}>
              <PillButton
                label={`Submit (${selected.length})`}
                tone="primary"
                compact
                disabled={busy || selected.length === 0}
                onPress={() => void run(() => onAnswerMulti(card.id, selected))}
              />
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

export function NativeChatDock({
  state,
  composerFocused,
  onAnswer,
  onAnswerMulti,
  onAnswerText,
  onCancelQueued,
  onCancelQueuedItem,
  onEditQueuedItem,
  onReorderQueued,
  onCutInQueued,
  onOpenTerminal,
  onReviewChanges,
}: NativeChatDockProps) {
  const [tasksOpen, setTasksOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);

  const isWorking = state.disposition === 'queue' || state.echoPending === true;

  useEffect(() => {
    if (!isWorking) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [isWorking]);

  const activeInteraction = state.interactions?.[0];
  const hasTasks = Boolean(state.plan && state.plan.items.length > 0);
  const queuedItems = state.queuedItems ?? [];
  const hasQueue = queuedItems.length > 0;
  const showBlocked = !state.draft && state.disposition === 'terminal' && !activeInteraction;

  // On phone: folded Tasks tray / queue card step aside while composer has focus or a pending question is open.
  const showTasks = hasTasks && !(activeInteraction && !tasksOpen) && !(composerFocused && !tasksOpen);
  const showQueue = hasQueue && !(composerFocused && !queueOpen);

  if (!state.outcome && !showTasks && !activeInteraction && !showBlocked && !showQueue && !state.changedFiles && !isWorking) {
    return null;
  }

  return (
    <View style={styles.dock}>
      {state.outcome ? (
        <View style={[styles.outcomeRow, { backgroundColor: colors.dangerSoft, borderRadius: radii.sm }]}>
          <Icon as={IconAlertCircle} size="sm" tone="danger" />
          <Text style={{ color: colors.danger, fontSize: typeScale.micro.fontSize, flex: 1 }}>
            {state.outcome}
          </Text>
        </View>
      ) : null}

      {showTasks && state.plan ? (() => {
        const items = state.plan.items;
        const doneCount = items.filter((i) => i.status === 'completed' || i.status === 'done').length;
        const counted = items.filter((i) => i.status !== 'dropped').length;
        const finished = counted > 0 && doneCount >= counted;
        const activeItem = items.find((i) => i.status === 'active') ?? items.find((i) => i.status === 'pending');
        const curLabel = finished ? 'All done' : (activeItem?.text ?? '');
        let lastPhase = '';
        return (
          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.borderStrong, borderRadius: radii.md }]}>
            <Pressable onPress={() => setTasksOpen((v) => !v)} style={styles.cardHeader}>
              <Text style={{ color: colors.text, fontSize: typeScale.small.fontSize, fontWeight: '600' }}>Tasks</Text>
              <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>
                {doneCount}/{counted}
              </Text>
              {!tasksOpen && curLabel ? (
                <Text
                  numberOfLines={1}
                  style={{ color: finished ? colors.textMuted : colors.text, fontSize: typeScale.micro.fontSize, flex: 1 }}>
                  {curLabel}
                </Text>
              ) : (
                <View style={{ flex: 1 }} />
              )}
              <Icon as={tasksOpen ? IconChevronDown : IconChevronRight} size="sm" tone="muted" />
            </Pressable>
            {tasksOpen ? (
              <ScrollView style={{ maxHeight: 240 }} contentContainerStyle={{ gap: 6, paddingTop: 4 }}>
                {items.map((item, idx) => {
                  const showPhase = Boolean(item.phase && item.phase !== lastPhase);
                  if (item.phase) lastPhase = item.phase;
                  const isDone = item.status === 'completed' || item.status === 'done';
                  const isActive = item.status === 'active';
                  const isBlocked = item.status === 'blocked';
                  const isDropped = item.status === 'dropped';
                  return (
                    <View key={idx} style={{ gap: 4 }}>
                      {showPhase ? (
                        <Text
                          style={{
                            color: colors.textMuted,
                            fontSize: typeScale.micro.fontSize,
                            fontWeight: '600',
                            marginLeft: 26,
                            marginTop: idx === 0 ? 0 : 4,
                          }}>
                          {item.phase}
                        </Text>
                      ) : null}
                      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                        <View style={{ width: 18, height: 20, alignItems: 'center', justifyContent: 'center' }}>
                          {isDone ? (
                            <Icon as={IconCircleCheck} size="sm" tone="muted" />
                          ) : isActive ? (
                            <View
                              style={{
                                width: 12,
                                height: 12,
                                borderRadius: 6,
                                borderWidth: 1.5,
                                borderColor: colors.text,
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}>
                              <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: colors.text }} />
                            </View>
                          ) : isBlocked ? (
                            <Icon as={IconAlertCircle} size="sm" tone="attention" />
                          ) : isDropped ? (
                            <View style={{ width: 9, height: 1.5, backgroundColor: colors.textSubtle }} />
                          ) : (
                            <Icon as={IconCircle} size="sm" tone="muted" />
                          )}
                        </View>
                        <Text
                          style={{
                            color: isDropped ? colors.textSubtle : isDone ? colors.textMuted : colors.text,
                            fontSize: typeScale.small.fontSize,
                            lineHeight: 20,
                            textDecorationLine: isDropped ? 'line-through' : 'none',
                            flex: 1,
                          }}>
                          {item.text}
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        );
      })() : null}

      {activeInteraction ? (
        <InteractionCard
          card={activeInteraction}
          onAnswer={onAnswer}
          onAnswerMulti={onAnswerMulti}
          onAnswerText={onAnswerText}
        />
      ) : null}

      {showBlocked ? (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.attention, borderRadius: radii.md }]}>
          <View style={styles.cardHeader}>
            <Icon as={IconTerminal2} size="sm" tone="attention" />
            <Text style={{ color: colors.text, fontSize: typeScale.small.fontSize, fontWeight: '600', flex: 1 }}>
              Agent needs attention in Terminal
            </Text>
            <PillButton label="Open Terminal" tone="tonal" compact onPress={onOpenTerminal} />
          </View>
        </View>
      ) : null}

      {showQueue ? (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radii.md }]}>
          <Pressable onPress={() => setQueueOpen((v) => !v)} style={styles.cardHeader}>
            <Icon as={queueOpen ? IconChevronDown : IconChevronRight} size="sm" tone="muted" />
            <Text numberOfLines={1} style={{ color: colors.text, fontSize: typeScale.small.fontSize, fontWeight: '600', flex: 1 }}>
              Queued ({queuedItems.length}){!queueOpen && queuedItems[queuedItems.length - 1] ? ` · ${queuedItems[queuedItems.length - 1]!.text}` : ''}
            </Text>
            <Pressable onPress={() => void onCancelQueued()}>
              <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>Clear all</Text>
            </Pressable>
          </Pressable>
          {queueOpen ? (
            <View style={{ gap: 8 }}>
              {queuedItems.map((item, idx) => {
                const isEditing = editingId === item.id && item.id !== '';
                return (
                  <View
                    key={item.id || `local-${idx}`}
                    style={[styles.queueRow, { backgroundColor: colors.surfaceRaised, borderRadius: radii.sm }]}>
                    {isEditing ? (
                      <View style={{ flex: 1, gap: 6 }}>
                        <TextInput
                          value={editingText}
                          onChangeText={setEditingText}
                          style={[styles.inlineInput, { color: colors.text, borderColor: colors.border, borderRadius: radii.sm }]}
                        />
                        <View style={styles.rowActions}>
                          <PillButton label="Cancel" tone="soft" compact onPress={() => setEditingId(null)} />
                          <PillButton
                            label="Save"
                            tone="primary"
                            compact
                            onPress={() => {
                              const next = editingText.trim();
                              setEditingId(null);
                              if (next) void onEditQueuedItem(item.id, next);
                            }}
                          />
                        </View>
                      </View>
                    ) : (
                      <>
                        <Text numberOfLines={2} style={{ color: colors.text, fontSize: typeScale.small.fontSize, flex: 1 }}>
                          {idx === 0 ? '[next] ' : ''}
                          {item.text}
                        </Text>
                        {item.id ? (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            {state.features.reorder && idx > 0 ? (
                              <Pressable onPress={() => void onReorderQueued(item.id, idx - 1)} hitSlop={6}>
                                <Icon as={IconArrowUp} size="sm" tone="muted" />
                              </Pressable>
                            ) : null}
                            {state.features.reorder && idx < queuedItems.length - 1 ? (
                              <Pressable onPress={() => void onReorderQueued(item.id, idx + 1)} hitSlop={6}>
                                <Icon as={IconArrowDown} size="sm" tone="muted" />
                              </Pressable>
                            ) : null}
                            {state.features.edit ? (
                              <Pressable
                                onPress={() => {
                                  setEditingId(item.id);
                                  setEditingText(item.text);
                                }}
                                hitSlop={6}>
                                <Icon as={IconPencil} size="sm" tone="muted" />
                              </Pressable>
                            ) : null}
                            <Pressable onPress={() => void onCutInQueued(item.id, item.text)} hitSlop={6}>
                              <Icon as={IconCheck} size="sm" tone="accent" />
                            </Pressable>
                            <Pressable onPress={() => void onCancelQueuedItem(item.id)} hitSlop={6}>
                              <Icon as={IconX} size="sm" tone="muted" />
                            </Pressable>
                          </View>
                        ) : null}
                      </>
                    )}
                  </View>
                );
              })}
            </View>
          ) : null}
        </View>
      ) : null}

      {state.canReview && state.changedFiles && state.changedFiles > 0 ? (
        <Pressable
          onPress={() => onReviewChanges('')}
          style={[styles.pillRow, { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radii.pill }]}>
          <Icon as={IconFileDiff} size="sm" tone="muted" />
          <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize, flex: 1 }}>
            {state.changedFiles} {state.changedFiles === 1 ? 'file' : 'files'} changed
          </Text>
          <Text style={{ color: colors.accentText, fontSize: typeScale.micro.fontSize, fontWeight: '600' }}>Review</Text>
        </Pressable>
      ) : null}

      {isWorking ? (
        <View style={styles.workingRow}>
          <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>
            Working…{elapsedSec > 0 ? ` ${elapsedSec}s` : ''}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { paddingHorizontal: 14, paddingBottom: 8, gap: 8 },
  card: { borderWidth: 1, padding: 12, gap: 8 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  optionList: { gap: 6 },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  inlineInput: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14 },
  rowActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  outcomeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8 },
  queueRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8 },
  pillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  workingRow: { paddingHorizontal: 4, paddingVertical: 2 },
});
