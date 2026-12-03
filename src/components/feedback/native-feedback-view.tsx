// [INPUT]: FeedbackController (`createFeedbackController`), backSignal, and onOpenThread / onWebUrl / onReady callbacks.
// [OUTPUT]: NativeFeedbackView — native React Native Feedback inbox (thread list with search, thread timeline with
//           Markdown descriptions, single/multiple/text answer forms, End / Delete actions, offline & outbox banners).
// [POS]: Native replacement for WebView `ChatPageView route="feedback"` on mobile; zero WebView dependency.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Banner } from '@/components/banner';
import { NativeMarkdown } from '@/components/chat/native-markdown';
import { EmptyState } from '@/components/empty-state';
import { Icon } from '@/components/icon';
import { Flash } from '@/components/motion';
import { PillButton } from '@/components/pill-button';
import { SearchField } from '@/components/search-field';
import { ListSkeleton } from '@/components/skeletons';
import { askToShow } from '@/features/feedback/ask-focus';
import type { FeedbackAnswer, FeedbackAsk, FeedbackContextRef, FeedbackThreadSummary } from '@/contracts/host-v3';
import {
  OFFLINE_MARK,
  QUEUED_MARK,
  type FeedbackPageView,
} from '@/features/feedback/controller';
import { confirmAction } from '@/lib/confirm-action';
import { formatAgo } from '@/lib/format-time';
import {
  IconCheck,
  IconChevronRight,
  IconCircle,
  IconCircleCheck,
  IconInbox,
  IconTrash,
} from '@/theme/glyphs';
import { colors, radii, spacing, type as typeScale } from '@/theme/tokens';

export interface FeedbackBridgeController {
  call(method: string, args: readonly unknown[]): Promise<unknown>;
}

export interface NativeFeedbackViewProps {
  controller: FeedbackBridgeController;
  backSignal: number;
  onOpenThread: (thread: { id: string; title: string } | null) => void;
  onWebUrl: (url: string) => void;
  onReady?: () => void;
}

function AskAnswerForm({
  ask,
  queued,
  onSubmit,
  onEnd,
}: {
  ask: FeedbackAsk;
  queued: boolean;
  onSubmit: (answers: Record<string, FeedbackAnswer>, context: FeedbackContextRef[]) => Promise<void>;
  onEnd: () => Promise<void>;
}) {
  const [answers, setAnswers] = useState<Record<string, FeedbackAnswer>>(() => {
    const init: Record<string, FeedbackAnswer> = {};
    for (const q of ask.questions) {
      init[q.id] = { selected: [], custom: '' };
    }
    return init;
  });
  const [pickedCtx, setPickedCtx] = useState<FeedbackContextRef[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleOption = (qId: string, multi: boolean, opt: string) => {
    setAnswers((prev) => {
      const cur = prev[qId] ?? { selected: [], custom: '' };
      if (!multi) {
        return { ...prev, [qId]: { ...cur, selected: [opt] } };
      }
      const next = cur.selected.includes(opt) ? cur.selected.filter((x) => x !== opt) : [...cur.selected, opt];
      return { ...prev, [qId]: { ...cur, selected: next } };
    });
  };

  const setCustom = (qId: string, text: string) => {
    setAnswers((prev) => {
      const cur = prev[qId] ?? { selected: [], custom: '' };
      return { ...prev, [qId]: { ...cur, custom: text } };
    });
  };

  const toggleSuggest = (ref: FeedbackContextRef) => {
    setPickedCtx((prev) =>
      prev.some((x) => x.kind === ref.kind && x.name === ref.name)
        ? prev.filter((x) => !(x.kind === ref.kind && x.name === ref.name))
        : [...prev, ref],
    );
  };

  const canSubmit =
    !busy &&
    !queued &&
    ask.questions.every((q) => {
      if (!q.required) return true;
      const a = answers[q.id];
      return Boolean(a && (a.selected.length > 0 || (a.custom ?? '').trim().length > 0));
    });

  const handleSend = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    try {
      const cleaned: Record<string, FeedbackAnswer> = {};
      for (const q of ask.questions) {
        const a = answers[q.id] ?? { selected: [], custom: '' };
        const custom = (a.custom ?? '').trim();
        cleaned[q.id] = custom ? { selected: a.selected, custom } : { selected: a.selected };
      }
      await onSubmit(cleaned, pickedCtx);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.startsWith(QUEUED_MARK)) {
        setError('Queued offline — will send automatically when your Mac is reachable.');
      } else {
        setError(msg.replace(OFFLINE_MARK, ''));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleEnd = () => {
    confirmAction({
      title: 'Close this question?',
      message: 'The Agent will be told you ended the request without answering.',
      confirmLabel: 'End',
      destructive: true,
      onConfirm: () => {
        setBusy(true);
        void onEnd()
          .catch((e) => setError((e instanceof Error ? e.message : String(e)).replace(OFFLINE_MARK, '')))
          .finally(() => setBusy(false));
      },
    });
  };

  return (
    <View style={{ gap: 12 }}>
      {ask.questions.map((q) => {
        const ans = answers[q.id] ?? { selected: [], custom: '' };
        const isMulti = q.type === 'multiple';
        return (
          <View key={q.id} style={{ gap: 6 }}>
            <Text style={{ color: colors.text, fontSize: typeScale.body.fontSize, fontWeight: '600' }}>
              {q.text}
              {q.required ? <Text style={{ color: colors.danger }}> *</Text> : null}
            </Text>

            {q.options && q.options.length > 0 ? (
              <View style={{ gap: 6 }}>
                {q.options.map((opt) => {
                  const chosen = ans.selected.includes(opt);
                  return (
                    <Pressable
                      key={opt}
                      disabled={busy || queued}
                      onPress={() => toggleOption(q.id, isMulti, opt)}
                      style={[
                        styles.optionRow,
                        {
                          backgroundColor: chosen ? colors.accentSoft : colors.surfaceRaised,
                          borderColor: chosen ? colors.accent : colors.border,
                          borderRadius: radii.sm,
                        },
                      ]}>
                      <Icon
                        as={chosen ? (isMulti ? IconCircleCheck : IconCheck) : IconCircle}
                        size="sm"
                        tone={chosen ? 'accent' : 'muted'}
                      />
                      <Text style={{ color: chosen ? colors.accentText : colors.text, fontSize: typeScale.small.fontSize, flex: 1 }}>
                        {opt}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {q.type === 'text' || q.allowCustom ? (
              <TextInput
                editable={!busy && !queued}
                value={ans.custom ?? ''}
                onChangeText={(txt) => setCustom(q.id, txt)}
                placeholder={q.placeholder || (q.type === 'text' ? 'Type your answer…' : 'Additional notes (optional)…')}
                placeholderTextColor={colors.textSubtle}
                multiline
                style={[
                  styles.textArea,
                  {
                    color: colors.text,
                    backgroundColor: colors.surfaceRaised,
                    borderColor: colors.border,
                    borderRadius: radii.sm,
                  },
                ]}
              />
            ) : null}
          </View>
        );
      })}

      {ask.suggest && ask.suggest.length > 0 ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>Suggested context</Text>
          <View style={styles.chipWrap}>
            {ask.suggest.map((ref) => {
              const active = pickedCtx.some((x) => x.kind === ref.kind && x.name === ref.name);
              return (
                <Pressable
                  key={`${ref.kind}:${ref.name}`}
                  onPress={() => toggleSuggest(ref)}
                  style={[
                    styles.ctxChip,
                    {
                      backgroundColor: active ? colors.accentSoft : colors.surfaceRaised,
                      borderColor: active ? colors.accent : colors.border,
                      borderRadius: radii.pill,
                    },
                  ]}>
                  <Text style={{ color: active ? colors.accentText : colors.textMuted, fontSize: typeScale.micro.fontSize }}>
                    {ref.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {error ? <Text style={{ color: colors.danger, fontSize: typeScale.micro.fontSize }}>{error}</Text> : null}

      {queued ? (
        <Text style={{ color: colors.attention, fontSize: typeScale.small.fontSize }}>
          Answer queued — waiting for Mac connection…
        </Text>
      ) : (
        <View style={styles.formActions}>
          {ask.state === 'pending' ? (
            <PillButton label="End" tone="soft" compact disabled={busy} onPress={handleEnd} />
          ) : null}
          <PillButton
            label={ask.state === 'expired' ? 'Send late answer' : 'Submit'}
            tone="primary"
            compact
            disabled={!canSubmit}
            onPress={() => void handleSend()}
          />
        </View>
      )}
    </View>
  );
}

export function NativeFeedbackView({
  controller,
  backSignal,
  onOpenThread,
  onWebUrl,
  onReady,
}: NativeFeedbackViewProps) {
  const [view, setView] = useState<FeedbackPageView | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const readyFired = useRef(false);
  const prevBack = useRef(backSignal);
  const scrollRef = useRef<ScrollView>(null);
  // The ask a notification named (with its thread), and the thread whose opening position has been set.
  const landing = useRef<{ thread: string; ask: string } | null>(null);
  const positioned = useRef('');
  // The ask the thread just scrolled itself to: it flashes once so the eye knows where it landed.
  const [landedAsk, setLandedAsk] = useState('');

  const load = useCallback(
    async (threadId: string, search: string, isManual = false) => {
      if (isManual) setRefreshing(true);
      try {
        const res = (await controller.call('feedback.Snapshot', [threadId, search])) as FeedbackPageView;
        setView(res);
        setError(null);
        if (res.webUrl) onWebUrl(res.webUrl);
        if (res.focus?.thread) landing.current = { thread: res.focus.thread, ask: res.focus.ask };
        if (res.focus?.thread && res.focus.thread !== threadId) {
          setSelectedId(res.focus.thread);
        }
        if (!readyFired.current) {
          readyFired.current = true;
          onReady?.();
        }
      } catch (e) {
        const msg = (e instanceof Error ? e.message : String(e)).replace(OFFLINE_MARK, '');
        setError(msg);
        if (!readyFired.current) {
          readyFired.current = true;
          onReady?.();
        }
      } finally {
        if (isManual) setRefreshing(false);
      }
    },
    [controller, onReady, onWebUrl],
  );

  useEffect(() => {
    void load(selectedId, query);
    const timer = setInterval(() => void load(selectedId, query), 4000);
    return () => clearInterval(timer);
  }, [load, selectedId, query]);

  // Opening a thread positions it again; leaving one forgets where it was.
  useEffect(() => {
    positioned.current = '';
    setLandedAsk('');
  }, [selectedId]);

  // App-bar Back returns from thread detail to list
  useEffect(() => {
    if (backSignal === prevBack.current) return;
    prevBack.current = backSignal;
    setSelectedId('');
  }, [backSignal]);

  // Sync open thread title to app bar
  useEffect(() => {
    if (!selectedId) {
      onOpenThread(null);
      return;
    }
    const title =
      view?.detail?.id === selectedId
        ? view.detail.title
        : view?.threads.find((t) => t.id === selectedId)?.title ?? 'Thread';
    onOpenThread({ id: selectedId, title });
  }, [selectedId, view?.detail?.id, view?.detail?.title, view?.threads, onOpenThread]);

  const handleDeleteThread = (thread: FeedbackThreadSummary) => {
    if (!view?.canManage) return;
    confirmAction({
      title: 'Delete thread?',
      message: `Remove "${thread.title}" from the Feedback inbox?`,
      confirmLabel: 'Delete',
      destructive: true,
      onConfirm: () => {
        void controller
          .call('feedback.DeleteThreads', [[thread.id]])
          .then(() => {
            if (selectedId === thread.id) setSelectedId('');
            return load('', query);
          })
          .catch((e) => setError((e instanceof Error ? e.message : String(e)).replace(OFFLINE_MARK, '')));
      },
    });
  };

  if (!view && error) {
    return (
      <EmptyState
        icon={IconInbox}
        title="Couldn’t load Feedback"
        text={error}
        action="Retry"
        onAction={() => void load(selectedId, query, true)}
      />
    );
  }

  if (!view) {
    return (
      <View style={{ flex: 1, paddingHorizontal: spacing.screen, paddingTop: 12 }}>
        <ListSkeleton rows={4} />
      </View>
    );
  }

  if (!view.online && view.threads.length === 0) {
    return (
      <EmptyState
        icon={IconInbox}
        title="Feedback service is offline"
        text="Start Solco on your Mac to receive and answer Agent questions."
        action="Refresh"
        onAction={() => void load(selectedId, query, true)}
      />
    );
  }

  const queuedSet = new Set((view.queued ?? []).map((q) => q.ask));

  // Thread detail timeline
  if (selectedId) {
    const detail = view.detail && view.detail.id === selectedId ? view.detail : null;
    return (
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1, backgroundColor: colors.canvas }}
        contentContainerStyle={styles.detailContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void load(selectedId, query, true)} tintColor={colors.textMuted} />
        }>
        {view.stale && !view.refreshing ? (
          <Banner tone="warn" text="Showing saved copy — Mac is currently unreachable." />
        ) : null}

        {!detail ? (
          <ListSkeleton rows={3} />
        ) : (
          <>
            <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radii.md }]}>
              <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>
                {[detail.project, detail.branch, detail.client].filter(Boolean).join(' · ')}
              </Text>
              {detail.task ? <NativeMarkdown text={detail.task} /> : null}
            </View>

            {(detail.asks ?? []).map((ask) => {
              const canAnswer = ask.state === 'pending' || ask.state === 'expired';
              return (
                <View
                  key={ask.id}
                  // A thread opens on the ask that needs the user (or the one a notification named), not on the task at the top.
                  onLayout={(event) => {
                    if (positioned.current === selectedId) return;
                    const named = landing.current?.thread === selectedId ? landing.current.ask : undefined;
                    if (askToShow(detail.asks ?? [], named) !== ask.id) return;
                    positioned.current = selectedId;
                    scrollRef.current?.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - 12), animated: false });
                    setLandedAsk(ask.id);
                  }}
                  style={[
                    styles.card,
                    {
                      backgroundColor: colors.surface,
                      borderColor: ask.state === 'pending' ? colors.accent : colors.border,
                      borderRadius: radii.md,
                    },
                  ]}>
                  {landedAsk === ask.id ? <Flash radius={radii.md} /> : null}
                  <View style={styles.askHead}>
                    <Text
                      style={{
                        color:
                          ask.state === 'pending'
                            ? colors.accentText
                            : ask.state === 'answered'
                              ? colors.success
                              : colors.textMuted,
                        fontSize: typeScale.micro.fontSize,
                        fontWeight: '600',
                      }}>
                      {ask.state.toUpperCase()}
                      {ask.disconnected ? ' · agent disconnected' : ''}
                    </Text>
                    <Text style={{ color: colors.textSubtle, fontSize: typeScale.micro.fontSize }}>
                      {formatAgo(ask.createdAt, Date.now(), { dateAfterDays: 7 })}
                    </Text>
                  </View>

                  {ask.description ? <NativeMarkdown text={ask.description} /> : null}

                  {canAnswer ? (
                    <AskAnswerForm
                      ask={ask}
                      queued={queuedSet.has(ask.id)}
                      onSubmit={async (ans, ctx) => {
                        await controller.call('feedback.Answer', [ask.id, ans, [], ctx]);
                        await load(selectedId, query);
                      }}
                      onEnd={async () => {
                        await controller.call('feedback.End', [ask.id]);
                        await load(selectedId, query);
                      }}
                    />
                  ) : (
                    <View style={{ gap: 8 }}>
                      {ask.questions.map((q) => {
                        const a = ask.answers?.[q.id];
                        const answerText = a
                          ? [...a.selected, ...(a.custom ? [a.custom] : [])].join(', ')
                          : '—';
                        return (
                          <View key={q.id} style={{ gap: 2 }}>
                            <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>{q.text}</Text>
                            <Text style={{ color: colors.text, fontSize: typeScale.small.fontSize }}>{answerText}</Text>
                          </View>
                        );
                      })}
                    </View>
                  )}
                </View>
              );
            })}
          </>
        )}
      </ScrollView>
    );
  }

  // Thread list view
  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <View style={styles.searchWrap}>
        <SearchField value={query} onChangeText={setQuery} placeholder="Search threads…" autoFocus={false} />
      </View>

      {view.stale && !view.refreshing ? (
        <View style={{ paddingHorizontal: spacing.screen, paddingBottom: 8 }}>
          <Banner tone="warn" text="Showing saved copy — Mac is currently unreachable." />
        </View>
      ) : null}

      {view.threads.length === 0 ? (
        <EmptyState
          icon={IconInbox}
          title={query ? 'No matching threads' : 'No Feedback threads yet'}
          text={query ? 'Try a different search term.' : 'Questions from external Agents will appear here.'}
        />
      ) : (
        <FlatList
          data={view.threads}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => void load('', query, true)} tintColor={colors.textMuted} />
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => setSelectedId(item.id)}
              style={[
                styles.threadRow,
                {
                  backgroundColor: colors.surface,
                  borderColor: item.waiting > 0 ? colors.accent : colors.border,
                  borderRadius: radii.md,
                },
              ]}>
              <View style={{ flex: 1, gap: 4 }}>
                <View style={styles.threadHead}>
                  <Text numberOfLines={1} style={{ color: colors.text, fontSize: typeScale.body.fontSize, fontWeight: '600', flex: 1 }}>
                    {item.title}
                  </Text>
                  {item.waiting > 0 ? (
                    <View style={[styles.badge, { backgroundColor: colors.accentSoft, borderRadius: radii.pill }]}>
                      <Text style={{ color: colors.accentText, fontSize: typeScale.micro.fontSize, fontWeight: '600' }}>
                        {item.waiting} waiting
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>
                  {[item.project, item.client, formatAgo(item.lastAt, Date.now(), { dateAfterDays: 7 })].filter(Boolean).join(' · ')}
                </Text>
                {item.preview ? (
                  <Text numberOfLines={2} style={{ color: colors.textSubtle, fontSize: typeScale.small.fontSize }}>
                    {item.preview}
                  </Text>
                ) : null}
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {view.canManage ? (
                  <Pressable onPress={() => handleDeleteThread(item)} hitSlop={8}>
                    <Icon as={IconTrash} size="sm" tone="muted" />
                  </Pressable>
                ) : null}
                <Icon as={IconChevronRight} size="sm" tone="muted" />
              </View>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  searchWrap: { paddingHorizontal: spacing.screen, paddingTop: 10, paddingBottom: 8 },
  listContent: { paddingHorizontal: spacing.screen, paddingBottom: 24, gap: 10 },
  threadRow: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, padding: 14, gap: 10 },
  threadHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  badge: { paddingHorizontal: 8, paddingVertical: 2 },
  detailContent: { padding: spacing.screen, paddingBottom: 32, gap: 12 },
  card: { borderWidth: 1, padding: 14, gap: 10 },
  askHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  optionRow: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, gap: 8 },
  textArea: { borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, minHeight: 72, fontSize: 15, textAlignVertical: 'top' },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  ctxChip: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 5 },
  formActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
});
