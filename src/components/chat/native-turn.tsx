// [INPUT]: one ChatTurn, turn index, optional echoPending/canReview/subagents flags, and callbacks.
// [OUTPUT]: NativeTurnRow — renders user bubble (auto-folded past 10 lines) or assistant turn in chronological
//           timeline segments (strictly separated Thinking folds and aggregated Tool call groups per 2026-12-01
//           decision, interleaved Markdown prose, Sub-agent cards, Changes card, selectable text everywhere).
// [POS]: Native turn presenter inside NativeChatView; zero WebView dependency.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Icon } from '@/components/icon';
import type { ChatTurn, SubagentView } from '@/contracts/host-v3';
import { buildTurnSegments, toolGroupSummary } from '@/features/chat/chat-format';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconFileDiff,
  IconPencil,
  IconSparkles,
  IconTerminal2,
} from '@/theme/glyphs';
import { colors, radii, type as typeScale } from '@/theme/tokens';

import { NativeMarkdown } from './native-markdown';

const USER_FOLD_LINES = 10;
const USER_PREVIEW_LINES = 8;

type SubagentCard = SubagentView['subagent'];

export interface NativeTurnRowProps {
  turn: ChatTurn;
  echoPending?: boolean;
  canReview?: boolean;
  subagents?: readonly SubagentCard[];
  onEditUser?: (text: string) => void;
  onReviewChanges?: (path: string) => void;
  onOpenSubagent?: (id: string) => void;
}

function formatTurnTime(tsMs?: number): string {
  if (!tsMs) return '';
  const date = new Date(tsMs);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const hm = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return hm;
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`;
}

export function NativeTurnRow({
  turn,
  echoPending = false,
  canReview = false,
  subagents,
  onEditUser,
  onReviewChanges,
  onOpenSubagent,
}: NativeTurnRowProps) {
  const [userExpanded, setUserExpanded] = useState(false);
  const [openFolds, setOpenFolds] = useState<Record<string, boolean>>({});
  const [openTools, setOpenTools] = useState<Record<string, boolean>>({});
  const [footerOpen, setFooterOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const toggleFold = (key: string) => {
    setOpenFolds((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleToolDetail = (key: string) => {
    setOpenTools((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const subagentMap = useMemo(() => {
    const map = new Map<string, SubagentCard>();
    for (const sub of subagents ?? []) map.set(sub.id, sub);
    return map;
  }, [subagents]);

  const segments = useMemo(() => {
    const known = subagentMap.size > 0 ? new Set(subagentMap.keys()) : undefined;
    return buildTurnSegments(turn, known);
  }, [turn, subagentMap]);

  const copyText = (value: string) => {
    void Clipboard.setStringAsync(value);
    void Haptics.selectionAsync().catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  if (turn.user) {
    const raw = turn.text ?? '';
    const lines = raw.split('\n');
    const foldable = lines.length > USER_FOLD_LINES;
    const display = !foldable || userExpanded ? raw : lines.slice(0, USER_PREVIEW_LINES).join('\n');

    return (
      <View style={styles.userWrap}>
        {turn.compactedBefore ? (
          <View style={styles.compactRow}>
            <View style={[styles.compactLine, { backgroundColor: colors.border }]} />
            <Text style={{ color: colors.textSubtle, fontSize: typeScale.micro.fontSize }}>Context compacted</Text>
            <View style={[styles.compactLine, { backgroundColor: colors.border }]} />
          </View>
        ) : null}
        <Pressable
          onPress={() => setFooterOpen((v) => !v)}
          style={[
            styles.userBubble,
            { backgroundColor: colors.user, borderRadius: radii.bubble, opacity: echoPending ? 0.78 : 1 },
          ]}>
          <Text selectable style={{ color: colors.text, fontSize: typeScale.body.fontSize, lineHeight: typeScale.body.lineHeight }}>
            {display}
          </Text>
          {foldable ? (
            <Pressable onPress={() => setUserExpanded((v) => !v)} style={styles.foldMore}>
              <Text style={{ color: colors.accentText, fontSize: typeScale.small.fontSize }}>
                {userExpanded ? 'Show less' : `Show all ${lines.length} lines`}
              </Text>
            </Pressable>
          ) : null}
        </Pressable>
        {footerOpen ? (
          <View style={styles.userFooter}>
            {turn.tsMs ? (
              <Text style={{ color: colors.textSubtle, fontSize: typeScale.micro.fontSize }}>
                {formatTurnTime(turn.tsMs)}
              </Text>
            ) : null}
            <Pressable onPress={() => copyText(raw)} style={styles.footerBtn}>
              <Icon as={copied ? IconCheck : IconCopy} size="sm" tone={copied ? 'success' : 'muted'} />
              <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>{copied ? 'Copied' : 'Copy'}</Text>
            </Pressable>
            {onEditUser ? (
              <Pressable onPress={() => onEditUser(raw)} style={styles.footerBtn}>
                <Icon as={IconPencil} size="sm" tone="muted" />
                <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>Reuse</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }

  const prose = turn.narration?.trim() || turn.text?.trim() || '';

  return (
    <View style={styles.assistantWrap}>
      {turn.compactedBefore ? (
        <View style={styles.compactRow}>
          <View style={[styles.compactLine, { backgroundColor: colors.border }]} />
          <Text style={{ color: colors.textSubtle, fontSize: typeScale.micro.fontSize }}>Context compacted</Text>
          <View style={[styles.compactLine, { backgroundColor: colors.border }]} />
        </View>
      ) : null}

      {/* Chronological timeline segments: Thinking, Tools, Sub-agents, Prose */}
      {segments.map((seg, segIdx) => {
        if (seg.kind === 'thinking') {
          const foldKey = `think:${seg.at}:${segIdx}`;
          const isOpen = Boolean(openFolds[foldKey]);
          const body = seg.items.join('\n\n');
          return (
            <View key={foldKey} style={styles.foldGroup}>
              <Pressable
                accessibilityRole="button"
                onPress={() => toggleFold(foldKey)}
                style={styles.foldTrigger}>
                <Icon as={isOpen ? IconChevronDown : IconChevronRight} size="sm" tone="muted" />
                <Icon as={IconSparkles} size="sm" tone="muted" />
                <Text style={{ color: colors.textMuted, fontSize: typeScale.small.fontSize }}>Thinking</Text>
              </Pressable>
              {isOpen ? (
                <View style={[styles.foldBody, { borderLeftColor: colors.border }]}>
                  <Text selectable style={{ color: colors.textMuted, fontSize: typeScale.small.fontSize, lineHeight: 20 }}>
                    {body}
                  </Text>
                </View>
              ) : null}
            </View>
          );
        }

        if (seg.kind === 'tools') {
          const foldKey = `tools:${seg.at}:${segIdx}`;
          const isOpen = Boolean(openFolds[foldKey]);
          const errCount = seg.items.filter((t) => t.isError).length;
          return (
            <View key={foldKey} style={styles.foldGroup}>
              <Pressable
                accessibilityRole="button"
                onPress={() => toggleFold(foldKey)}
                style={styles.foldTrigger}>
                <Icon as={isOpen ? IconChevronDown : IconChevronRight} size="sm" tone="muted" />
                <Icon as={IconTerminal2} size="sm" tone="muted" />
                <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: typeScale.small.fontSize, flex: 1 }}>
                  {toolGroupSummary(seg.items)}
                </Text>
                {errCount > 0 ? (
                  <Text style={{ color: colors.danger, fontSize: typeScale.micro.fontSize }}>
                    {errCount} failed
                  </Text>
                ) : null}
              </Pressable>
              {isOpen ? (
                <View style={[styles.toolList, { borderLeftColor: colors.border }]}>
                  {seg.items.map((tool, i) => {
                    const detailKey = `${foldKey}:${i}`;
                    const hasDetail = Boolean(tool.input?.trim() || tool.output?.trim());
                    const detailOpen = Boolean(openTools[detailKey]);
                    const preview = tool.input?.trim().split('\n')[0]?.slice(0, 80) ?? '';
                    return (
                      <View
                        key={detailKey}
                        style={[
                          styles.toolRow,
                          {
                            backgroundColor: colors.surface,
                            borderColor: tool.isError ? colors.danger : colors.border,
                            borderRadius: radii.sm,
                          },
                        ]}>
                        <Pressable
                          disabled={!hasDetail}
                          onPress={() => toggleToolDetail(detailKey)}
                          style={styles.toolHead}>
                          <Text
                            numberOfLines={1}
                            style={{
                              color: tool.isError ? colors.danger : colors.text,
                              fontSize: typeScale.small.fontSize,
                              fontWeight: '600',
                            }}>
                            {tool.name}
                          </Text>
                          {preview ? (
                            <Text
                              numberOfLines={1}
                              style={{ color: colors.textMuted, fontFamily: 'monospace', fontSize: 11.5, flex: 1 }}>
                              {preview}
                            </Text>
                          ) : null}
                          {tool.isError ? (
                            <Text style={{ color: colors.danger, fontSize: typeScale.micro.fontSize }}>failed</Text>
                          ) : null}
                        </Pressable>
                        {hasDetail && detailOpen ? (
                          <View style={styles.toolDetail}>
                            {tool.input?.trim() ? (
                              <Text selectable style={{ color: colors.textMuted, fontFamily: 'monospace', fontSize: 12 }}>
                                {tool.input.trim()}
                              </Text>
                            ) : null}
                            {tool.output?.trim() ? (
                              <Text
                                selectable
                                style={{
                                  color: tool.isError ? colors.danger : colors.textSubtle,
                                  fontFamily: 'monospace',
                                  fontSize: 11.5,
                                }}>
                                {tool.output.trim()}
                              </Text>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}
            </View>
          );
        }

        if (seg.kind === 'agents') {
          const cards = seg.ids
            .map((id) => subagentMap.get(id))
            .filter((s): s is SubagentCard => Boolean(s));
          if (cards.length === 0) return null;
          return (
            <View key={`agents:${seg.at}:${segIdx}`} style={styles.subList}>
              {cards.map((sub) => (
                <Pressable
                  key={sub.id}
                  accessibilityRole="button"
                  onPress={() => onOpenSubagent?.(sub.id)}
                  style={[
                    styles.subCard,
                    { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radii.md },
                  ]}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text numberOfLines={1} style={{ color: colors.text, fontSize: typeScale.small.fontSize, fontWeight: '600' }}>
                      {sub.description || sub.type || sub.provider}
                    </Text>
                    <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>
                      {sub.status} · {sub.toolCalls} tool calls
                    </Text>
                  </View>
                  <Icon as={IconChevronRight} size="sm" tone="muted" />
                </Pressable>
              ))}
            </View>
          );
        }

        return (
          <Pressable key={`text:${seg.at}:${segIdx}`} onPress={() => setFooterOpen((v) => !v)}>
            <NativeMarkdown text={seg.text} />
          </Pressable>
        );
      })}

      {turn.failed ? (
        <Text style={{ color: colors.danger, fontSize: typeScale.small.fontSize }}>Stopped</Text>
      ) : null}

      {/* Changes card */}
      {turn.changes && turn.changes.length > 0 ? (
        <View
          style={[
            styles.changesCard,
            { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radii.md },
          ]}>
          <View style={styles.changesHead}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
              <Icon as={IconFileDiff} size="sm" tone="muted" />
              <Text numberOfLines={1} style={{ color: colors.text, fontSize: typeScale.small.fontSize, fontWeight: '600' }}>
                Changes ({turn.changes.length})
              </Text>
            </View>
            {canReview && onReviewChanges ? (
              <Pressable onPress={() => onReviewChanges('')}>
                <Text style={{ color: colors.accentText, fontSize: typeScale.small.fontSize, fontWeight: '600' }}>Review</Text>
              </Pressable>
            ) : null}
          </View>
          {turn.changes.map((ch, idx) => (
            <Pressable
              key={idx}
              disabled={!canReview || !onReviewChanges}
              onPress={() => onReviewChanges?.(ch.path)}
              style={styles.changeRow}>
              <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: typeScale.small.fontSize, flex: 1 }}>
                {ch.path}
              </Text>
              {ch.counted ? (
                <Text style={{ fontSize: typeScale.micro.fontSize, fontFamily: 'monospace' }}>
                  <Text style={{ color: colors.success }}>+{ch.additions ?? 0} </Text>
                  <Text style={{ color: colors.danger }}>-{ch.deletions ?? 0}</Text>
                </Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : null}

      {/* Tap-to-reveal footer */}
      {footerOpen && prose ? (
        <View style={styles.assistantFooter}>
          {turn.tsMs ? (
            <Text style={{ color: colors.textSubtle, fontSize: typeScale.micro.fontSize }}>
              {formatTurnTime(turn.tsMs)}
            </Text>
          ) : null}
          <Pressable onPress={() => copyText(prose)} style={styles.footerBtn}>
            <Icon as={copied ? IconCheck : IconCopy} size="sm" tone={copied ? 'success' : 'muted'} />
            <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>{copied ? 'Copied' : 'Copy'}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  userWrap: { alignItems: 'flex-end', gap: 6, marginVertical: 4 },
  userBubble: { maxWidth: '86%', paddingHorizontal: 15, paddingVertical: 11 },
  foldMore: { marginTop: 6 },
  userFooter: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingRight: 4 },
  assistantWrap: { gap: 8, marginVertical: 6 },
  assistantFooter: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 2 },
  footerBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2 },
  compactRow: { flexDirection: 'row', alignItems: 'center', gap: 10, width: '100%', marginVertical: 8 },
  compactLine: { flex: 1, height: StyleSheet.hairlineWidth },
  foldGroup: { gap: 6 },
  foldTrigger: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 2 },
  foldBody: { borderLeftWidth: 2, paddingLeft: 10, marginLeft: 6 },
  toolList: { borderLeftWidth: 2, paddingLeft: 10, marginLeft: 6, gap: 6 },
  toolRow: { borderWidth: 1, padding: 10, gap: 6 },
  toolHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  toolDetail: { gap: 6, paddingTop: 4 },
  subList: { gap: 6 },
  subCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  changesCard: { borderWidth: 1, padding: 12, gap: 6 },
  changesHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  changeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 2 },
});
