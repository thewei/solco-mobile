// [INPUT]: Markdown text string and optional link/copy callbacks.
// [OUTPUT]: NativeMarkdown — pure React Native Markdown renderer (headings, paragraphs, lists, blockquotes,
//           inline bold/italic/code/links, and fenced code blocks that auto-fold past 30 lines with copy).
// [POS]: Native presentation for Assistant prose in Solco Mobile Chat View; zero WebView dependency.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useMemo, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Icon } from '@/components/icon';
import { parseMarkdownBlocks } from '@/features/chat/chat-format';
import { IconCheck, IconChevronDown, IconChevronRight, IconCopy } from '@/theme/glyphs';
import { colors, radii, type as typeScale } from '@/theme/tokens';

const CODE_FOLD_LINES = 30;
const CODE_FOLD_PREVIEW = 18;

type InlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'italic'; text: string }
  | { kind: 'link'; label: string; url: string };

function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const regex = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\[[^\]\n]+\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: 'text', text: text.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push({ kind: 'code', text: raw.slice(1, -1) });
    } else if ((raw.startsWith('**') && raw.endsWith('**')) || (raw.startsWith('__') && raw.endsWith('__'))) {
      tokens.push({ kind: 'bold', text: raw.slice(2, -2) });
    } else if (raw.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(raw);
      if (linkMatch) tokens.push({ kind: 'link', label: linkMatch[1]!, url: linkMatch[2]! });
      else tokens.push({ kind: 'text', text: raw });
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      tokens.push({ kind: 'italic', text: raw.slice(1, -1) });
    } else {
      tokens.push({ kind: 'text', text: raw });
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push({ kind: 'text', text: text.slice(lastIndex) });
  }
  return tokens;
}

function InlineText({ text, baseStyle }: { text: string; baseStyle?: object }) {
  const tokens = useMemo(() => tokenizeInline(text), [text]);
  return (
    <Text selectable style={[{ color: colors.text, fontSize: typeScale.body.fontSize, lineHeight: typeScale.body.lineHeight }, baseStyle]}>
      {tokens.map((tok, idx) => {
        switch (tok.kind) {
          case 'code':
            return (
              <Text
                key={idx}
                style={{
                  fontFamily: 'monospace',
                  fontSize: typeScale.small.fontSize,
                  backgroundColor: colors.surfaceRaised,
                  color: colors.text,
                }}>
                {` ${tok.text} `}
              </Text>
            );
          case 'bold':
            return (
              <Text key={idx} style={{ fontWeight: '700' }}>
                {tok.text}
              </Text>
            );
          case 'italic':
            return (
              <Text key={idx} style={{ fontStyle: 'italic' }}>
                {tok.text}
              </Text>
            );
          case 'link':
            return (
              <Text
                key={idx}
                style={{ color: colors.accentText, textDecorationLine: 'underline' }}
                onPress={() => {
                  if (/^(https?|mailto):/i.test(tok.url)) void Linking.openURL(tok.url);
                }}>
                {tok.label}
              </Text>
            );
          default:
            return <Text key={idx}>{tok.text}</Text>;
        }
      })}
    </Text>
  );
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const lines = useMemo(() => code.split('\n'), [code]);
  const foldable = lines.length > CODE_FOLD_LINES;
  const [expanded, setExpanded] = useState(!foldable);
  const [copied, setCopied] = useState(false);

  const visibleCode = expanded ? code : lines.slice(0, CODE_FOLD_PREVIEW).join('\n');

  const onCopy = () => {
    void Clipboard.setStringAsync(code);
    void Haptics.selectionAsync().catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <View
      style={[
        styles.codeBox,
        { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radii.sm },
      ]}>
      <View style={[styles.codeHeader, { borderBottomColor: colors.border }]}>
        <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize, fontFamily: 'monospace' }}>
          {lang || 'text'} · {lines.length} lines
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Copy code" onPress={onCopy} style={styles.codeCopyBtn}>
          <Icon as={copied ? IconCheck : IconCopy} size="sm" tone={copied ? 'success' : 'muted'} />
          <Text style={{ color: copied ? colors.success : colors.textMuted, fontSize: typeScale.micro.fontSize }}>
            {copied ? 'Copied' : 'Copy'}
          </Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.codeScroll}>
        <Text selectable style={{ color: colors.text, fontFamily: 'monospace', fontSize: 12.5, lineHeight: 19 }}>
          {visibleCode}
        </Text>
      </ScrollView>
      {foldable ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setExpanded((v) => !v)}
          style={[styles.codeFoldBtn, { borderTopColor: colors.border }]}>
          <Icon as={expanded ? IconChevronDown : IconChevronRight} size="sm" tone="muted" />
          <Text style={{ color: colors.textMuted, fontSize: typeScale.micro.fontSize }}>
            {expanded ? 'Collapse code' : `Show all ${lines.length} lines`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function NativeMarkdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
  if (blocks.length === 0) return null;

  return (
    <View style={styles.root}>
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case 'heading': {
            const size = block.level === 1 ? 20 : block.level === 2 ? 18 : 16;
            return (
              <InlineText
                key={idx}
                text={block.text}
                baseStyle={{ fontSize: size, lineHeight: size + 6, fontWeight: '700', marginTop: idx === 0 ? 0 : 6 }}
              />
            );
          }
          case 'code':
            return <CodeBlock key={idx} lang={block.lang} code={block.code} />;
          case 'quote':
            return (
              <View key={idx} style={[styles.quote, { borderLeftColor: colors.borderStrong }]}>
                <InlineText text={block.text} baseStyle={{ color: colors.textMuted }} />
              </View>
            );
          case 'list':
            return (
              <View key={idx} style={styles.list}>
                {block.items.map((item, itemIdx) => (
                  <View key={itemIdx} style={styles.listRow}>
                    <Text style={{ color: colors.textMuted, fontSize: typeScale.body.fontSize, lineHeight: typeScale.body.lineHeight }}>•</Text>
                    <View style={{ flex: 1 }}>
                      <InlineText text={item} />
                    </View>
                  </View>
                ))}
              </View>
            );
          case 'rule':
            return <View key={idx} style={[styles.rule, { backgroundColor: colors.border }]} />;
          default:
            return <InlineText key={idx} text={block.text} />;
        }
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 10 },
  codeBox: { borderWidth: 1, overflow: 'hidden' },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeCopyBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2, paddingHorizontal: 4 },
  codeScroll: { padding: 12 },
  codeFoldBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  quote: { borderLeftWidth: 3, paddingLeft: 12, paddingVertical: 2 },
  list: { gap: 6 },
  listRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
});
