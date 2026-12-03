// [INPUT]: ChatViewModel, conversationId, optional seedDraft/injectedDraft, and NativeChatController callbacks.
// [OUTPUT]: NativeChatComposer — native React Native composer with focus-aware auto-growing height (28→48→200px),
//           `/` `$` `@` completion tray, standalone Model & Thinking-effort switchers, SVG context progress ring
//           with detail sheet & /compact action, attachment chips, Send / Queue / Stop.
// [POS]: Native replacement for solco/frontend composer.tsx + context.tsx on mobile; zero WebView dependency.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { Icon } from '@/components/icon';
import { chipRoom, estimateTextWidth, fitChips, type ChipLevel, type ChipWidths } from '@/lib/fit-chips';
import { OptionSheet } from '@/components/option-sheet';
import { pressStyle } from '@/components/tap';
import {
  catalogHasCompact,
  contextLevel,
  formatContextTokens,
  effortShortLabel,
  effortTone,
  matchComposerTrigger,
  shortenModelName,
  shortModelName,
} from '@/features/chat/chat-format';
import type { ChatViewCatalog, ChatViewModel } from '@/features/chat/chat-view-model';
import {
  IconCheck,
  IconChevronDown,
  IconCpu,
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

// Toolbar geometry the chip planner needs (kept next to `styles.modelChip` / `iconBtn`).
const TOOL_GAP = 6;
const CHIP_PAD = 22; // 10 + 10 horizontal padding + 2 border
const GLYPH = 16;
const CHIP_ICON_ONLY = 32; // a square, like `iconBtn`
const MODEL_TEXT_MAX = 112;
const EFFORT_TEXT_MAX = 72;

/** Widths of the Model and Thinking chips at each level, from estimated text widths. */
function chipPlanWidths(modelLabel: string, effortLabel: string, fontSize: number): { model: ChipWidths; effort: ChipWidths } {
  const text = (value: string, max: number) => Math.min(estimateTextWidth(value, fontSize), max);
  return {
    model: {
      full: CHIP_PAD + text(modelLabel || 'Model', MODEL_TEXT_MAX) + 4 + GLYPH,
      short: CHIP_PAD + text(shortenModelName(modelLabel || 'Model'), MODEL_TEXT_MAX) + 4 + GLYPH,
      icon: CHIP_ICON_ONLY,
    },
    effort: {
      full: CHIP_PAD + GLYPH + 4 + text(effortLabel, EFFORT_TEXT_MAX) + 4 + GLYPH,
      short: CHIP_PAD + GLYPH + 4 + text(effortShortLabel(effortLabel), EFFORT_TEXT_MAX) + 4 + GLYPH,
      icon: CHIP_ICON_ONLY,
    },
  };
}

const RING_RADIUS = 6.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function ContextRing({ fraction, level }: { fraction: number | null; level: '' | 'warn' | 'full' }) {
  const stroke =
    level === 'full'
      ? colors.danger
      : level === 'warn'
        ? colors.attention
        : fraction === null
          ? colors.textSubtle
          : colors.textMuted;
  const clamped = fraction === null ? 1 : Math.max(0.02, Math.min(1, fraction));
  return (
    <Svg width={18} height={18} viewBox="0 0 18 18">
      <Circle cx={9} cy={9} r={RING_RADIUS} fill="none" stroke={colors.borderStrong} strokeWidth={2.2} />
      <Circle
        cx={9}
        cy={9}
        r={RING_RADIUS}
        fill="none"
        stroke={stroke}
        strokeWidth={2.2}
        strokeDasharray={fraction === null ? undefined : `${clamped * RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
        strokeLinecap="round"
        rotation={-90}
        origin="9, 9"
      />
    </Svg>
  );
}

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
  const [effortSheetOpen, setEffortSheetOpen] = useState(false);
  // Toolbar and its right cluster as laid out: the room the Model / Thinking chips share (0 until measured = roomy).
  const [barWidth, setBarWidth] = useState(0);
  const [rightWidth, setRightWidth] = useState(0);
  const [selectedEffort, setSelectedEffort] = useState<string>('');
  const [contextSheetOpen, setContextSheetOpen] = useState(false);

  // Sync draft when conversation switches
  useEffect(() => {
    const cached = draftCache.get(conversationId);
    setText(cached !== undefined ? cached : seedDraft);
    setAttachments([]);
    setError(null);
    setModelSheetOpen(false);
    setEffortSheetOpen(false);
    setContextSheetOpen(false);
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

  const usedTokens = state.contextTokens ?? 0;
  const windowTokens = state.contextWindow ?? 0;
  const contextFraction =
    usedTokens > 0 && windowTokens > 0 ? Math.min(1, usedTokens / windowTokens) : null;
  const ctxLevel = contextFraction !== null ? contextLevel(contextFraction) : '';
  const contextPct = contextFraction !== null ? Math.round(contextFraction * 100) : null;
  const hasCompact = catalogHasCompact(catalog?.commands);

  const modelLabel = shortModelName(state.model || catalog?.defaultModel);
  const hasModelControl = Boolean(catalog?.canSwitchModel || catalog?.modelPicker);
  const hasUserTurn = state.turns.some((t) => t.user);
  const placeholder = hasUserTurn ? 'Message…' : '@ file · / commands · $ skills';
  const showToolbar = focused || attachments.length > 0 || text.length > 0 || isWorking || usedTokens > 0;

  const efforts = useMemo(() => {
    const currentModelObj = catalog?.models.find(
      (m) =>
        state.model &&
        (m.id === state.model || m.id.endsWith(`/${state.model}`) || state.model.startsWith(`${m.id} (`)),
    );
    return currentModelObj?.efforts?.length ? currentModelObj.efforts : (catalog?.efforts ?? []);
  }, [catalog, state.model]);
  const effortLabel = useMemo(() => {
    if (efforts.length === 0) return '';
    if (state.model) {
      const matched = efforts.find(
        (e) => e.send === `/model ${state.model}` || state.model!.includes(`(${e.label})`),
      );
      if (matched) return matched.label;
    }
    if (selectedEffort && efforts.some((e) => e.label === selectedEffort)) return selectedEffort;
    return 'Effort';
  }, [efforts, state.model, selectedEffort]);

  const hasEffortControl = efforts.length > 0;
  const chipLevels = useMemo(() => {
    const plan = chipPlanWidths(modelLabel, effortLabel, typeScale.micro.fontSize);
    const entries: { key: 'model' | 'effort'; widths: ChipWidths }[] = [];
    if (hasModelControl) entries.push({ key: 'model', widths: plan.model });
    if (hasEffortControl) entries.push({ key: 'effort', widths: plan.effort });
    const out: Record<'model' | 'effort', ChipLevel> = { model: 'full', effort: 'full' };
    if (barWidth <= 0 || entries.length === 0) return out;
    const leading = state.features.attach ? CHIP_ICON_ONLY + TOOL_GAP : 0;
    const levels = fitChips(
      chipRoom(barWidth, leading, rightWidth, TOOL_GAP),
      TOOL_GAP,
      entries.map((e) => e.widths),
    );
    entries.forEach((e, i) => {
      out[e.key] = levels[i] ?? 'full';
    });
    return out;
  }, [barWidth, rightWidth, modelLabel, effortLabel, hasModelControl, hasEffortControl, state.features.attach]);

  return (
    <View style={styles.wrap}>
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
            style={[
              styles.input,
              {
                color: colors.text,
                minHeight: focused ? 48 : 28,
                maxHeight: 200,
              },
            ]}
          />

          {/* Compact resting send button when not expanded */}
          {!showToolbar && canSend ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send"
              onPress={() => void handleSubmit(false)}
              style={pressStyle(styles.sendBtn, { backgroundColor: colors.accent })}>
              <Icon as={IconSend} size="sm" tone="onAccent" />
            </Pressable>
          ) : null}
        </View>

        {showToolbar ? (
          <View style={styles.toolbar} onLayout={(e) => setBarWidth(Math.round(e.nativeEvent.layout.width))}>
            <View style={styles.toolLeft}>
              {state.features.attach ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Attach file"
                  onPress={() => void handleAttach()}
                  style={pressStyle(styles.iconBtn, { backgroundColor: colors.surfaceRaised })}>
                  <Icon as={IconPlus} size="sm" tone="text" />
                </Pressable>
              ) : null}
              {hasModelControl ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Model: ${modelLabel || 'none'}`}
                  onPress={() => setModelSheetOpen(true)}
                  style={pressStyle(
                    styles.modelChip,
                    chipLevels.model === 'icon' && styles.chipIconOnly,
                    { backgroundColor: colors.surfaceRaised, borderColor: colors.border },
                  )}>
                  {chipLevels.model === 'icon' ? (
                    <Icon as={IconCpu} size="sm" tone="muted" />
                  ) : (
                    <>
                      <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize, maxWidth: MODEL_TEXT_MAX }}>
                        {chipLevels.model === 'short' ? shortenModelName(modelLabel || 'Model') : modelLabel || 'Model'}
                      </Text>
                      <Icon as={IconChevronDown} size="sm" tone="muted" />
                    </>
                  )}
                </Pressable>
              ) : null}
              {hasEffortControl ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Thinking effort: ${effortLabel}`}
                  onPress={() => setEffortSheetOpen(true)}
                  style={pressStyle(
                    styles.modelChip,
                    chipLevels.effort === 'icon' && styles.chipIconOnly,
                    { backgroundColor: colors.surfaceRaised, borderColor: colors.border },
                  )}>
                  <Icon as={IconSparkles} size="sm" tone={effortTone(effortLabel)} />
                  {chipLevels.effort === 'icon' ? null : (
                    <>
                      <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize, maxWidth: EFFORT_TEXT_MAX }}>
                        {chipLevels.effort === 'short' ? effortShortLabel(effortLabel) : effortLabel}
                      </Text>
                      <Icon as={IconChevronDown} size="sm" tone="muted" />
                    </>
                  )}
                </Pressable>
              ) : null}
            </View>

            <View style={styles.toolRight} onLayout={(e) => setRightWidth(Math.round(e.nativeEvent.layout.width))}>
              {usedTokens > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Context window"
                  onPress={() => setContextSheetOpen(true)}
                  style={pressStyle(styles.ringBtn, { backgroundColor: contextSheetOpen ? colors.surfaceRaised : 'transparent' })}>
                  <ContextRing fraction={contextFraction} level={ctxLevel} />
                  {ctxLevel && contextPct !== null ? (
                    <Text
                      style={{
                        color: ctxLevel === 'full' ? colors.danger : colors.attention,
                        fontSize: typeScale.micro.fontSize,
                        fontWeight: '600',
                      }}>
                      {contextPct}%
                    </Text>
                  ) : null}
                </Pressable>
              ) : null}

              {isWorking ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Stop agent"
                  onPress={() => void onStop().catch((e) => setError(e instanceof Error ? e.message : String(e)))}
                  style={pressStyle(styles.stopBtn, { backgroundColor: colors.dangerSoft, borderColor: colors.danger })}>
                  <Icon as={IconHandStop} size="sm" tone="danger" />
                </Pressable>
              ) : null}

              {isWorking && !state.features.queue && canSend ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Interrupt and send"
                  onPress={() => void handleSubmit(true)}
                  style={pressStyle(styles.sendBtn, { backgroundColor: colors.attention })}>
                  <Icon as={IconSend} size="sm" tone="onAccent" />
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isWorking ? 'Queue message' : 'Send message'}
                  disabled={!canSend}
                  onPress={() => void handleSubmit(false)}
                  style={pressStyle(
                    styles.sendBtn,
                    { backgroundColor: canSend ? colors.accent : colors.accentDim },
                  )}>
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

      {/* Model switcher sheet */}
      <OptionSheet visible={modelSheetOpen} title="Switch model" onClose={() => setModelSheetOpen(false)}>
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
            const active = m.id === state.model || Boolean(state.model && m.id.endsWith(`/${state.model}`));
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
        </View>
      </OptionSheet>

      {/* Standalone Thinking effort sheet */}
      <OptionSheet visible={effortSheetOpen} title="Thinking effort" onClose={() => setEffortSheetOpen(false)}>
        <View style={{ gap: 10 }}>
          {catalog?.effortNote ? (
            <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>{catalog.effortNote}</Text>
          ) : null}
          {efforts.map((eff) => {
            const active = eff.label === effortLabel;
            return (
              <Pressable
                key={eff.label}
                onPress={() => {
                  setEffortSheetOpen(false);
                  setSelectedEffort(eff.label);
                  void onSend(eff.send).catch((e) => setError(e instanceof Error ? e.message : String(e)));
                }}
                style={[styles.sheetRow, { backgroundColor: active ? colors.accentSoft : colors.surfaceRaised, borderRadius: radii.sm }]}>
                <Text style={{ color: active ? colors.accentText : colors.text, fontSize: typeScale.small.fontSize, flex: 1 }}>
                  {eff.label}
                </Text>
                {active ? <Icon as={IconCheck} size="sm" tone="accent" /> : null}
              </Pressable>
            );
          })}
        </View>
      </OptionSheet>

      {/* Context window detail sheet (.ctxcard) */}
      <OptionSheet visible={contextSheetOpen} title="Context window" onClose={() => setContextSheetOpen(false)}>
        <View style={{ gap: 12 }}>
          <View style={styles.ctxHeader}>
            <Text style={{ color: colors.textMuted, fontSize: typeScale.small.fontSize }}>Used</Text>
            <Text style={{ color: colors.text, fontSize: typeScale.small.fontSize, fontWeight: '600' }}>
              {contextFraction !== null
                ? `${formatContextTokens(usedTokens)} / ${formatContextTokens(windowTokens)} (${(contextFraction * 100).toFixed(1)}%)`
                : `${formatContextTokens(usedTokens)} tokens`}
            </Text>
          </View>
          {contextFraction !== null ? (
            <View style={[styles.ctxTrack, { backgroundColor: colors.surfaceRaised }]}>
              <View
                style={[
                  styles.ctxFill,
                  {
                    width: `${Math.max(2, Math.round(contextFraction * 100))}%`,
                    backgroundColor:
                      ctxLevel === 'full'
                        ? colors.danger
                        : ctxLevel === 'warn'
                          ? colors.attention
                          : colors.textMuted,
                  },
                ]}
              />
            </View>
          ) : (
            <Text style={{ color: colors.textSubtle, fontSize: typeScale.micro.fontSize }}>
              This agent does not report its window size.
            </Text>
          )}
          {hasCompact ? (
            <Pressable
              disabled={state.disposition !== 'ready'}
              onPress={() => {
                setContextSheetOpen(false);
                void onSend('/compact').catch((e) => setError(e instanceof Error ? e.message : String(e)));
              }}
              style={[
                styles.compactBtn,
                {
                  backgroundColor: ctxLevel ? colors.accentSoft : colors.surfaceRaised,
                  borderColor: ctxLevel ? colors.accent : colors.border,
                  borderRadius: radii.sm,
                  opacity: state.disposition === 'ready' ? 1 : 0.45,
                },
              ]}>
              <Text style={{ color: ctxLevel ? colors.accentText : colors.text, fontSize: typeScale.small.fontSize, fontWeight: '600' }}>
                Compact conversation
              </Text>
              <Text style={{ color: colors.textMuted, fontFamily: 'monospace', fontSize: typeScale.micro.fontSize }}>
                /compact
              </Text>
            </Pressable>
          ) : null}
        </View>
      </OptionSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 14, paddingBottom: 10, gap: 6 },
  suggestTray: { borderWidth: 1, overflow: 'hidden' },
  suggestRow: { paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, gap: 2 },
  box: { borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10, gap: 8 },
  chipRow: { gap: 6, paddingBottom: 2 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 5 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, fontSize: 16, lineHeight: 22, paddingVertical: 2 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  toolLeft: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  toolRight: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  chipIconOnly: { width: 32, paddingHorizontal: 0, justifyContent: 'center' },
  iconBtn: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  modelChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 16,
    borderWidth: 1,
    flexShrink: 0,
  },
  ringBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 32,
    paddingHorizontal: 6,
    borderRadius: 16,
  },
  stopBtn: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  sendBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  sheetRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 12, gap: 8 },
  ctxHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  ctxTrack: { height: 6, borderRadius: 3, overflow: 'hidden' },
  ctxFill: { height: 6, borderRadius: 3 },
  compactBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
});
