import { describe, expect, it } from 'vitest';

import { matchComposerTrigger, parseMarkdownBlocks, shortModelName } from './chat-format';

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
