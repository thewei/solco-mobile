import { describe, expect, it } from 'vitest';

import {
  buildTurnSegments,
  catalogHasCompact,
  contextLevel,
  formatContextTokens,
  matchComposerTrigger,
  parseMarkdownBlocks,
  shortModelName,
  shortenModelName,
  effortShortLabel,
  effortTone,
  toolGroupSummary,
} from './chat-format';

describe('parseMarkdownBlocks', () => {
  it('parses headings, code fences, lists, quotes, rules, and paragraphs', () => {
    const md = [
      '# Title',
      '',
      'Hello **world** with `code`.',
      '',
      '> quoted line',
      '',
      '- item one',
      '- item two',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '---',
    ].join('\n');

    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toEqual([
      { kind: 'heading', level: 1, text: 'Title' },
      { kind: 'paragraph', text: 'Hello **world** with `code`.' },
      { kind: 'quote', text: 'quoted line' },
      { kind: 'list', items: ['item one', 'item two'] },
      { kind: 'code', lang: 'ts', code: 'const x = 1;' },
      { kind: 'rule' },
    ]);
  });
});

describe('matchComposerTrigger', () => {
  it('matches slash, dollar, and at triggers at start, after space, and after CJK', () => {
    expect(matchComposerTrigger('/mod')).toEqual({ kind: 'slash', start: 0, query: 'mod' });
    expect(matchComposerTrigger('hello $sk')).toEqual({ kind: 'dollar', start: 6, query: 'sk' });
    expect(matchComposerTrigger('请查看@src/app')).toEqual({ kind: 'at', start: 3, query: 'src/app' });
  });

  it('ignores URLs and ratios', () => {
    expect(matchComposerTrigger('https://example.com')).toBeNull();
    expect(matchComposerTrigger('5/3')).toBeNull();
    expect(matchComposerTrigger('and/or')).toBeNull();
  });
});

describe('shortModelName', () => {
  it('strips provider prefix and date suffix', () => {
    expect(shortModelName('anthropic/claude-sonnet-4-20250514')).toBe('claude-sonnet-4');
    expect(shortModelName('gpt-5.1')).toBe('gpt-5.1');
  });
});

describe('buildTurnSegments', () => {
  it('preserves chronological order and aggregates only adjacent same-kind steps', () => {
    const segs = buildTurnSegments({
      steps: [
        { kind: 'thinking', text: 'first thought' },
        { kind: 'thinking', text: 'second thought' },
        { kind: 'tool', toolName: 'Read', toolInput: 'a.ts' },
        { kind: 'tool', toolName: 'Read', toolInput: 'b.ts' },
        { kind: 'narration', text: 'Intermediate note' },
        { kind: 'thinking', text: 'after edit' },
        { kind: 'tool', toolName: 'Bash', toolInput: 'pnpm test' },
        { kind: 'narration', text: 'Done.' },
      ],
    });
    expect(segs.map((s) => s.kind)).toEqual(['thinking', 'tools', 'text', 'thinking', 'tools', 'text']);
    expect(segs[0]?.kind === 'thinking' ? segs[0].items : []).toEqual(['first thought', 'second thought']);
    expect(segs[1]?.kind === 'tools' ? toolGroupSummary(segs[1].items) : '').toBe('2 tool calls · Read ×2');
  });
});

describe('context helpers', () => {
  it('formats token counts, computes levels, and detects /compact', () => {
    expect(formatContextTokens(850)).toBe('850');
    expect(formatContextTokens(132400)).toBe('132k');
    expect(formatContextTokens(1_200_000)).toBe('1.2M');
    expect(contextLevel(0.5)).toBe('');
    expect(contextLevel(0.75)).toBe('warn');
    expect(contextLevel(0.92)).toBe('full');
    expect(catalogHasCompact([{ name: '/compact', insert: '/compact' }])).toBe(true);
    expect(catalogHasCompact([{ name: '/clear', insert: '/clear' }])).toBe(false);
  });
});

describe('narrow chip labels', () => {
  it('drops vendor boilerplate before cutting', () => {
    expect(shortenModelName('claude-sonnet-4-5-latest')).toBe('sonnet-4-5');
    expect(shortenModelName('gpt-5')).toBe('gpt-5');
    expect(Array.from(shortenModelName('gpt-5.5-codex-extra-long')).length).toBe(12);
    expect(shortenModelName('gpt-5.5-codex-extra-long').endsWith('…')).toBe(true);
  });

  it('abbreviates effort labels', () => {
    expect(effortShortLabel('Medium')).toBe('Med');
    expect(effortShortLabel('Extra High')).toBe('XHigh');
    expect(effortShortLabel('High')).toBe('High');
  });

  it('colours effort by level with four distinct tones', () => {
    const tones = ['Low', 'Medium', 'High', 'XHigh'].map(effortTone);
    expect(new Set(tones).size).toBe(4);
  });
});
