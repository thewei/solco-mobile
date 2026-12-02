// [INPUT]: raw Markdown strings or composer draft text.
// [OUTPUT]: pure parsing/matching helpers for native Chat & Composer: `parseMarkdownBlocks`, `matchComposerTrigger`, `shortModelName`.
// [POS]: Pure TS utilities shared by `src/components/chat/*` and testable in Vitest without React Native imports.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

export type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'quote'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'rule' }
  | { kind: 'paragraph'; text: string };

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = /^```([^\s`]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test((lines[i] ?? '').trim())) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: 'rule' });
      i += 1;
      continue;
    }

    const headMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headMatch) {
      blocks.push({ kind: 'heading', level: headMatch[1]!.length, text: headMatch[2]! });
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'quote', text: quoteLines.join('\n') });
      continue;
    }

    if (/^([-*+]|\d+\.)\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? '').trim();
        const itemMatch = /^([-*+]|\d+\.)\s+(.+)$/.exec(cur);
        if (!itemMatch) break;
        items.push(itemMatch[2]!);
        i += 1;
      }
      blocks.push({ kind: 'list', items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^```/.test(curTrim) ||
        /^(#{1,6})\s+/.test(curTrim) ||
        curTrim.startsWith('>') ||
        /^([-*+]|\d+\.)\s+/.test(curTrim) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

export interface TriggerMatch {
  kind: 'slash' | 'dollar' | 'at';
  start: number;
  query: string;
}

/** Matches a trailing `/`, `$`, or `@` token respecting start-of-string, whitespace, or non-ASCII (CJK) boundaries. */
export function matchComposerTrigger(text: string): TriggerMatch | null {
  const atMatch = /(?:^|[\s\u0080-\uFFFF])@([^\s$@]*)$/.exec(text);
  if (atMatch) {
    const query = atMatch[1] ?? '';
    return { kind: 'at', start: text.length - query.length - 1, query };
  }
  const cmdMatch = /(?:^|[\s\u0080-\uFFFF])([/$])([^\s/$@]*)$/.exec(text);
  if (!cmdMatch) return null;
  const sigil = cmdMatch[1]!;
  const query = cmdMatch[2] ?? '';
  return {
    kind: sigil === '/' ? 'slash' : 'dollar',
    start: text.length - query.length - 1,
    query,
  };
}

export function shortModelName(raw?: string): string {
  if (!raw) return '';
  const withoutProvider = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
  return withoutProvider.replace(/-\d{8}$/, '');
}
