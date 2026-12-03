// [INPUT]: Markdown text string; optionally a file opener supplied by the page through MarkdownFileContext.
// [OUTPUT]: NativeMarkdown — draws the markdown-it tree from features/chat/markdown-ast: headings, paragraphs, nested ordered /
//           bullet / task lists, tables (horizontal scroll), quotes, rules, bold/italic/strike/inline code, web links, local-file links
//           as tappable path chips (never as raw `[x](file:///…)` source), and fenced code that folds past 30 lines with copy.
// [POS]: Native presentation for Assistant prose in Solco Mobile Chat View and Feedback; zero WebView dependency, no grammar of its own.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { createContext, useContext, useMemo, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Icon } from '@/components/icon';
import { classifyLink, parseMarkdown, type Align, type Block, type Inline, type ListItem } from '@/features/chat/markdown-ast';
import { IconCheck, IconChevronDown, IconChevronRight, IconCopy } from '@/theme/glyphs';
import { colors, monoFont, radii, type as typeScale } from '@/theme/tokens';

const CODE_FOLD_LINES = 30;
const CODE_FOLD_PREVIEW = 18;

const MONO = Platform.OS === 'ios' ? monoFont.ios : monoFont.android;
/** Thin spaces pad the code/path background without the word-gap a normal space leaves. */
const PAD = '\u2009';

export interface MarkdownFileRef {
  path: string;
  line?: string;
}

/** The page that knows which Workspace it shows returns true when it opened the file; false leaves the path as plain text. */
export const MarkdownFileContext = createContext<((ref: MarkdownFileRef) => boolean) | null>(null);

const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;

function plain(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.t) {
        case 'text':
        case 'code':
          return n.text;
        case 'image':
          return n.alt;
        case 'br':
          return ' ';
        default:
          return plain(n.children);
      }
    })
    .join('');
}

function Spans({ nodes }: { nodes: Inline[] }) {
  const openFile = useContext(MarkdownFileContext);
  return (
    <>
      {nodes.map((node, idx) => {
        switch (node.t) {
          case 'text':
            return <Text key={idx}>{node.text}</Text>;
          case 'br':
            return <Text key={idx}>{'\n'}</Text>;
          case 'code':
            return (
              <Text key={idx} style={{ fontFamily: MONO, fontSize: typeScale.small.fontSize, backgroundColor: colors.surfaceRaised, color: colors.text }}>
                {`${PAD}${node.text}${PAD}`}
              </Text>
            );
          case 'strong':
            return (
              <Text key={idx} style={{ fontWeight: '700' }}>
                <Spans nodes={node.children} />
              </Text>
            );
          case 'em':
            return (
              <Text key={idx} style={{ fontStyle: 'italic' }}>
                <Spans nodes={node.children} />
              </Text>
            );
          case 'del':
            return (
              <Text key={idx} style={{ textDecorationLine: 'line-through', color: colors.textMuted }}>
                <Spans nodes={node.children} />
              </Text>
            );
          case 'image':
            return (
              <Text key={idx} style={{ color: colors.textMuted }}>
                {node.alt ? `[${node.alt}]` : '[image]'}
              </Text>
            );
          case 'link': {
            const target = classifyLink(node.href);
            if (target.kind === 'web') {
              return (
                <Text key={idx} style={{ color: colors.accentText, textDecorationLine: 'underline' }} onPress={() => void Linking.openURL(target.url)}>
                  <Spans nodes={node.children} />
                </Text>
              );
            }
            if (target.kind === 'file') {
              // The label is usually the file name; when it is the whole path, show the name and keep the path for the tap.
              const label = plain(node.children).trim();
              const shown = !label || label === node.href || label === target.path ? baseName(target.path) : label;
              const chip = `${PAD}${shown}${target.line ? `:${target.line}` : ''}${PAD}`;
              const open = openFile ? () => openFile({ path: target.path, line: target.line }) : undefined;
              return (
                <Text
                  key={idx}
                  accessibilityRole={open ? 'link' : undefined}
                  style={{ fontFamily: MONO, fontSize: typeScale.small.fontSize, backgroundColor: colors.surfaceRaised, color: open ? colors.accentText : colors.text }}
                  onPress={open}>
                  {chip}
                </Text>
              );
            }
            // Anchors, javascript:, custom schemes: show the label, do nothing.
            return (
              <Text key={idx}>
                <Spans nodes={node.children} />
              </Text>
            );
          }
        }
      })}
    </>
  );
}

function InlineText({ nodes, baseStyle }: { nodes: Inline[]; baseStyle?: object }) {
  return (
    <Text selectable style={[{ color: colors.text, fontSize: typeScale.body.fontSize, lineHeight: typeScale.body.lineHeight }, baseStyle]}>
      <Spans nodes={nodes} />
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

const HEADING_SIZE = [0, 20, 18, 16, 15, 15, 15] as const;
const ALIGN: Record<'left' | 'center' | 'right', 'left' | 'center' | 'right'> = { left: 'left', center: 'center', right: 'right' };
const textAlign = (align: Align) => (align ? ALIGN[align] : 'left');

function TaskBox({ checked }: { checked: boolean }) {
  return (
    <View
      style={{
        width: 16,
        height: 16,
        marginTop: 3,
        borderRadius: 4,
        borderWidth: 1.5,
        borderColor: checked ? colors.accent : colors.borderStrong,
        backgroundColor: checked ? colors.accent : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      {checked ? <Icon as={IconCheck} size="inline" tone="onAccent" /> : null}
    </View>
  );
}

function ListBlock({ ordered, start, items, depth }: { ordered: boolean; start: number; items: ListItem[]; depth: number }) {
  return (
    <View style={styles.list}>
      {items.map((item, itemIdx) => (
        <View key={itemIdx} style={styles.listRow}>
          {item.checked !== undefined ? (
            <TaskBox checked={item.checked} />
          ) : (
            <Text style={[styles.marker, { color: colors.textMuted, fontSize: typeScale.body.fontSize, lineHeight: typeScale.body.lineHeight }, ordered ? styles.markerNumber : null]}>
              {ordered ? `${start + itemIdx}.` : depth % 2 === 0 ? '•' : '◦'}
            </Text>
          )}
          <View style={styles.listBody}>
            <Blocks blocks={item.blocks} depth={depth + 1} tight />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Column widths from the longest cell, so a narrow column does not take a wide one's space. */
function columnWidths(head: Inline[][], rows: Inline[][][]): number[] {
  return head.map((_, col) => {
    const longest = Math.max(plain(head[col] ?? []).length, ...rows.map((r) => plain(r[col] ?? []).length));
    return Math.min(260, Math.max(72, longest * 8 + 24));
  });
}

function TableBlock({ align, head, rows }: { align: Align[]; head: Inline[][]; rows: Inline[][][] }) {
  const widths = useMemo(() => columnWidths(head, rows), [head, rows]);
  const renderRow = (cells: Inline[][], header: boolean, key: string, last: boolean) => (
    <View key={key} style={{ flexDirection: 'row', borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth, borderBottomColor: colors.border, backgroundColor: header ? colors.surfaceRaised : 'transparent' }}>
      {widths.map((width, col) => (
        <View key={col} style={{ width, paddingHorizontal: 10, paddingVertical: 8, borderRightWidth: col === widths.length - 1 ? 0 : StyleSheet.hairlineWidth, borderRightColor: colors.border }}>
          <InlineText
            nodes={cells[col] ?? []}
            baseStyle={{ fontSize: typeScale.small.fontSize, lineHeight: typeScale.small.lineHeight, fontWeight: header ? '700' : '400', textAlign: textAlign(align[col] ?? null) }}
          />
        </View>
      ))}
    </View>
  );
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[styles.tableBox, { borderColor: colors.border }]}>
      <View>
        {renderRow(head, true, 'head', rows.length === 0)}
        {rows.map((row, idx) => renderRow(row, false, `r${idx}`, idx === rows.length - 1))}
      </View>
    </ScrollView>
  );
}

function Blocks({ blocks, depth = 0, tight = false }: { blocks: Block[]; depth?: number; tight?: boolean }) {
  return (
    <View style={tight ? styles.tight : styles.root}>
      {blocks.map((block, idx) => {
        switch (block.t) {
          case 'heading': {
            const size = HEADING_SIZE[block.level] ?? 15;
            return <InlineText key={idx} nodes={block.children} baseStyle={{ fontSize: size, lineHeight: size + 6, fontWeight: '700', marginTop: idx === 0 ? 0 : 6 }} />;
          }
          case 'paragraph':
            return <InlineText key={idx} nodes={block.children} />;
          case 'code':
            return <CodeBlock key={idx} lang={block.lang} code={block.code} />;
          case 'quote':
            return (
              <View key={idx} style={[styles.quote, { borderLeftColor: colors.borderStrong }]}>
                <Blocks blocks={block.children} depth={depth} tight />
              </View>
            );
          case 'list':
            return <ListBlock key={idx} ordered={block.ordered} start={block.start} items={block.items} depth={depth} />;
          case 'table':
            return <TableBlock key={idx} align={block.align} head={block.head} rows={block.rows} />;
          case 'rule':
            return <View key={idx} style={[styles.rule, { backgroundColor: colors.border }]} />;
        }
      })}
    </View>
  );
}

export function NativeMarkdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  if (blocks.length === 0) return null;
  return <Blocks blocks={blocks} />;
}

const styles = StyleSheet.create({
  root: { gap: 10 },
  tight: { gap: 6 },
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
  listBody: { flex: 1, minWidth: 0 },
  marker: { minWidth: 12, textAlign: 'center' },
  markerNumber: { minWidth: 22, textAlign: 'right' },
  tableBox: { borderWidth: 1, borderRadius: 8, alignSelf: 'stretch' },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
});
