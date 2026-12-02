// [INPUT]: ChatViewModel, conversationId, optional seedDraft/injectedDraft, and NativeChatController callbacks.
// [OUTPUT]: NativeChatComposer — native React Native composer with focus-expanded toolbar, `/` `$` `@` completion
//           tray, model & thinking-effort sheet, attachment chips, context usage indicator, Send / Queue / Stop.
// [POS]: Native replacement for solco/frontend composer.tsx on mobile; zero WebView dependency.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Icon } from '@/components/icon';
import { OptionSheet } from '@/components/option-sheet';
import { matchComposerTrigger, shortModelName } from '@/features/chat/chat-format';
import type { ChatViewCatalog, ChatViewModel } from '@/features/chat/chat-view-model';
import {
  IconCheck,
  IconChevronDown,
  IconFile,
  IconHandStop,
  IconPlus,
  IconSend,
  IconSparkles,
  IconX,
} from '@/theme/glyphs';
import { colors, radii, type as typeScale } from '@/theme/tokens';

// In-memory per-conversation draft retention across route transitions.
const draftCache = new Map<string, string>();

export interface NativeChatComposerProps {
  conversationId: string;
  state: ChatViewModel;
  seedDraft?: string;
  externalDraft?: { seq: number; text: string } | null;
  onFocusChange: (focused: boolean) => void;
  onSend: (text: string) => Promise<void>;
  onInterruptAndSend: (text: string) => Promise<void>;
  onStop: () => Promise<void>;
  onLoadCatalog: () => Promise<ChatViewCatalog>;
  onSwitchModel: (id: string) => Promise<void>;
  onListFiles: (token: string) => Promise<string[]>;
  onPickAttachment: () => Promise<string>;
}

export function NativeChatComposer({
  conversationId,
  state,
  seedDraft = '',
  externalDraft,
  onFocusChange,
  onSend,
  onInterruptAndSend,
  onStop,
  onLoadCatalog,
  onSwitchModel,
  onListFiles,
  onPickAttachment,
}: NativeChatComposerProps) {
  const [text, setText] = useState(() => draftCache.get(conversationId) || seedDraft);
  const [attachments, setAttachments] = useState<string[]>([]);
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<ChatViewCatalog | null>(null);
  const [fileHits, setFileHits] = useState<string[]>([]);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);

  // Sync draft when conversation switches
  useEffect(() => {
    const cached = draftCache.get(conversationId);
    setText(cached !== undefined ? cached : seedDraft);
    setAttachments([]);
    setError(null);
  }, [conversationId, seedDraft]);

  // External draft injection (e.g., tapping "Reuse" on a sent user turn)
  useEffect(() => {
    if (!externalDraft) return;
    setText(externalDraft.text);
    draftCache.set(conversationId, externalDraft.text);
  }, [externalDraft, conversationId]);

  const updateText = useCallback(
    (next: string) => {
      setText(next);
      draftCache.set(conversationId, next);
      if (error) setError(null);
    },
    [conversationId, error],
  );

  // Lazy load catalog once composer mounts or conversation changes
  useEffect(() => {
    let alive = true;
    void onLoadCatalog().then((cat) => {
      if (alive) setCatalog(cat);
    });
    return () => {
      alive = false;
    };
  }, [onLoadCatalog, conversationId]);

  const trigger = useMemo(() => matchComposerTrigger(text), [text]);

  useEffect(() => {
    if (!trigger || trigger.kind !== 'at') {
      setFileHits([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      void onListFiles(trigger.query).then((hits) => {
        if (alive) setFileHits(hits.slice(0, 12));
      });
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [trigger, onListFiles]);

  const suggestions = useMemo(() => {
    if (!trigger) return [];
    const q = trigger.query.toLowerCase();
    if (trigger.kind === 'at') {
      return fileHits.map((path) => ({
        key: `file:${path}`,
        label: path,
        detail: '',
        insert: /\s/.test(path) ? `@"${path}" ` : `@${path} `,
      }));
    }
    const pool =
      trigger.kind === 'dollar'
        ? (catalog?.skills ?? [])
        : [...(catalog?.commands ?? []), ...(catalog?.skills ?? [])];
    return pool
      .filter((entry) => !q || entry.name.toLowerCase().includes(q) || entry.insert.toLowerCase().includes(q))
      .slice(0, 14)
      .map((entry) => ({
        key: `${entry.kind}:${entry.name}`,
        label: entry.name,
        detail: entry.detail ?? '',
        insert: `${entry.insert} `,
      }));
  }, [trigger, catalog, fileHits]);

  const applySuggestion = (insert: string) => {
    if (!trigger) return;
    const next = text.slice(0, trigger.start) + insert;
    updateText(next);
  };

  const buildPayload = () => {
    const attachTokens = attachments.map((p) => (/\s/.test(p) ? `@"${p}"` : `@${p}`));
    return [...attachTokens, text.trim()].filter(Boolean).join(' ').trim();
  };

  const canSend = buildPayload().length > 0 && !sending;
  const isWorking = state.disposition === 'queue';

  const handleSubmit = async (interrupt = false) => {
    const payload = buildPayload();
    if (!payload || sending) return;
    setSending(true);
    setError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    try {
      if (interrupt) await onInterruptAndSend(payload);
      else await onSend(payload);
      updateText('');
      setAttachments([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  const handleAttach = async () => {
    if (!state.features.attach || sending) return;
    setError(null);
    try {
      const path = await onPickAttachment();
      if (path) setAttachments((prev) => (prev.includes(path) ? prev : [...prev, path]));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const contextRatio =
    state.contextTokens && state.contextWindow && state.contextWindow > 0
      ? Math.round((state.contextTokens / state.contextWindow) * 100)
      : null;

  const modelLabel = shortModelName(state.model || catalog?.defaultModel);
  const hasModelControl = Boolean(catalog?.canSwitchModel || catalog?.modelPicker);
  const hasUserTurn = state.turns.some((t) => t.user);
  const placeholder = hasUserTurn ? 'Message…' : '@ file · / commands · $ skills';
  const showToolbar = focused || attachments.length > 0 || text.length > 0 || isWorking;

  const currentModelObj = catalog?.models.find((m) => m.id === state.model);
  const efforts = currentModelObj?.efforts?.length ? currentModelObj.efforts : (catalog?.efforts ?? []);

  return (
    <View style={styles.wrap}>
      {contextRatio !== null && contextRatio >= 92 ? (
        <View style={styles.contextHint}>
          <Text style={{ color: colors.attention, fontSize: typeScale.micro.fontSize }}>
            Context is {contextRatio}% full · Consider /compact
          </Text>
        </View>
      ) : null}

      {error ? (
        <Text style={{ color: colors.danger, fontSize: typeScale.micro.fontSize, paddingHorizontal: 6 }}>
          {error}
        </Text>
      ) : null}

      {/* Autocomplete tray */}
      {suggestions.length > 0 ? (
        <View
          style={[
            styles.suggestTray,
            { backgroundColor: colors.menu, borderColor: colors.borderStrong, borderRadius: radii.md },
          ]}>
          <ScrollView keyboardShouldPersistTaps="always" style={{ maxHeight: 180 }}>
            {suggestions.map((item) => (
              <Pressable
                key={item.key}
                onPress={() => applySuggestion(item.insert)}
                style={[styles.suggestRow, { borderBottomColor: colors.border }]}>
                <Text numberOfLines={1} style={{ color: colors.text, fontSize: typeScale.small.fontSize, fontWeight: '500' }}>
                  {item.label}
                </Text>
                {item.detail ? (
                  <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>
                    {item.detail}
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {/* Main composer pill */}
      <View
        style={[
          styles.box,
          {
            backgroundColor: colors.composer,
            borderColor: focused ? colors.borderStrong : colors.composerBorder,
            borderRadius: radii.lg,
          },
        ]}>
        {attachments.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
            {attachments.map((path) => {
              const base = path.split('/').pop() || path;
              return (
                <View
                  key={path}
                  style={[styles.chip, { backgroundColor: colors.surfaceRaised, borderColor: colors.border, borderRadius: radii.pill }]}>
                  <Icon as={IconFile} size="sm" tone="muted" />
                  <Text numberOfLines={1} style={{ color: colors.text, fontSize: typeScale.micro.fontSize, maxWidth: 140 }}>
                    {base}
                  </Text>
                  <Pressable onPress={() => setAttachments((prev) => prev.filter((p) => p !== path))} hitSlop={6}>
                    <Icon as={IconX} size="sm" tone="muted" />
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        ) : null}

        <View style={styles.inputRow}>
          <TextInput
            value={text}
            onChangeText={updateText}
            onFocus={() => {
              setFocused(true);
              onFocusChange(true);
            }}
            onBlur={() => {
              setFocused(false);
              onFocusChange(false);
            }}
            placeholder={placeholder}
            placeholderTextColor={colors.textSubtle}
            multiline
            maxLength={32_000}
            style={[styles.input, { color: colors.text }]}
          />

          {/* Compact resting send button when not expanded */}
          {!showToolbar && canSend ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send"
              onPress={() => void handleSubmit(false)}
              style={[styles.sendBtn, { backgroundColor: colors.accent }]}>
              <Icon as={IconSend} size="sm" tone="onAccent" />
            </Pressable>
          ) : null}
        </View>

        {showToolbar ? (
          <View style={styles.toolbar}>
            <View style={styles.toolLeft}>
              {state.features.attach ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Attach file"
                  onPress={() => void handleAttach()}
                  style={[styles.iconBtn, { backgroundColor: colors.surfaceRaised }]}>
                  <Icon as={IconPlus} size="sm" tone="text" />
                </Pressable>
              ) : null}
              {hasModelControl ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Model"
                  onPress={() => setModelSheetOpen(true)}
                  style={[styles.modelChip, { backgroundColor: colors.surfaceRaised, borderColor: colors.border }]}>
                  <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize, maxWidth: 130 }}>
                    {modelLabel || 'Model'}
                  </Text>
                  <Icon as={IconChevronDown} size="sm" tone="muted" />
                </Pressable>
              ) : null}
              {contextRatio !== null && contextRatio >= 70 ? (
                <Text style={{ color: contextRatio >= 90 ? colors.attention : colors.textSubtle, fontSize: typeScale.micro.fontSize }}>
                  {contextRatio}%
                </Text>
              ) : null}
            </View>

            <View style={styles.toolRight}>
              {isWorking ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Stop agent"
                  onPress={() => void onStop().catch((e) => setError(e instanceof Error ? e.message : String(e)))}
                  style={[styles.stopBtn, { backgroundColor: colors.dangerSoft, borderColor: colors.danger }]}>
                  <Icon as={IconHandStop} size="sm" tone="danger" />
                </Pressable>
              ) : null}

              {isWorking && !state.features.queue && canSend ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Interrupt and send"
                  onPress={() => void handleSubmit(true)}
                  style={[styles.sendBtn, { backgroundColor: colors.attention }]}>
                  <Icon as={IconSend} size="sm" tone="onAccent" />
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isWorking ? 'Queue message' : 'Send message'}
                  disabled={!canSend}
                  onPress={() => void handleSubmit(false)}
                  style={[
                    styles.sendBtn,
                    { backgroundColor: canSend ? colors.accent : colors.accentDim },
                  ]}>
                  {sending ? (
                    <ActivityIndicator size="small" color={colors.onAccent} />
                  ) : (
                    <Icon as={IconSend} size="sm" tone="onAccent" />
                  )}
                </Pressable>
              )}
            </View>
          </View>
        ) : null}
      </View>

      {/* Model & Thinking effort sheet */}
      <OptionSheet visible={modelSheetOpen} title="Model & thinking" onClose={() => setModelSheetOpen(false)}>
        <View style={{ gap: 10 }}>
          {catalog?.modelNote ? (
            <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>{catalog.modelNote}</Text>
          ) : null}
          {catalog?.modelPicker && catalog.models.length === 0 ? (
            <Pressable
              onPress={() => {
                setModelSheetOpen(false);
                void onSend(catalog.modelPicker!);
              }}
              style={[styles.sheetRow, { backgroundColor: colors.surfaceRaised, borderRadius: radii.sm }]}>
              <Text style={{ color: colors.text, fontSize: typeScale.small.fontSize }}>
                Open {catalog.modelPicker} picker
              </Text>
            </Pressable>
          ) : null}
          {catalog?.models.map((m) => {
            const active = m.id === state.model;
            return (
              <Pressable
                key={m.id}
                onPress={() => {
                  setModelSheetOpen(false);
                  if (m.pick) void onSend(m.pick).catch((e) => setError(e instanceof Error ? e.message : String(e)));
                  else void onSwitchModel(m.id).catch((e) => setError(e instanceof Error ? e.message : String(e)));
                }}
                style={[styles.sheetRow, { backgroundColor: active ? colors.accentSoft : colors.surfaceRaised, borderRadius: radii.sm }]}>
                <Text style={{ color: active ? colors.accentText : colors.text, fontSize: typeScale.small.fontSize, flex: 1 }}>
                  {shortModelName(m.id)}
                </Text>
                {active ? <Icon as={IconCheck} size="sm" tone="accent" /> : null}
              </Pressable>
            );
          })}
          {efforts.length > 0 ? (
            <View style={{ gap: 6, marginTop: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Icon as={IconSparkles} size="sm" tone="muted" />
                <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize, fontWeight: '600' }}>
                  Thinking effort
                </Text>
              </View>
              {catalog?.effortNote ? (
                <Text style={{ color: colors.textSubtle, fontSize: typeScale.micro.fontSize }}>{catalog.effortNote}</Text>
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {efforts.map((eff) => (
                  <Pressable
                    key={eff.label}
                    onPress={() => {
                      setModelSheetOpen(false);
                      void onSend(eff.send).catch((e) => setError(e instanceof Error ? e.message : String(e)));
                    }}
                    style={[styles.effortChip, { backgroundColor: colors.surfaceRaised, borderColor: colors.border, borderRadius: radii.pill }]}>
                    <Text style={{ color: colors.text, fontSize: typeScale.small.fontSize }}>{eff.label}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}
        </View>
      </OptionSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 14, paddingBottom: 10, gap: 6 },
  contextHint: { paddingHorizontal: 6 },
  suggestTray: { borderWidth: 1, overflow: 'hidden' },
  suggestRow: { paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, gap: 2 },
  box: { borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10, gap: 8 },
  chipRow: { gap: 6, paddingBottom: 2 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 5 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, fontSize: 16, lineHeight: 22, maxHeight: 140, minHeight: 28, paddingVertical: 2 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  toolLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  toolRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iconBtn: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  modelChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 16,
    borderWidth: 1,
  },
  stopBtn: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  sendBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  sheetRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 12, gap: 8 },
  effortChip: { borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8 },
});
