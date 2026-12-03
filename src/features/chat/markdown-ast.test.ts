import { describe, expect, it } from 'vitest';

import { classifyLink, parseMarkdown, type Block, type Inline } from './markdown-ast';

const text = (inline: Inline[]): string =>
  inline
    .map((n) => {
      switch (n.t) {
        case 'text':
        case 'code':
          return n.text;
        case 'br':
          return '\n';
        case 'image':
          return n.alt;
        default:
          return text(n.children);
      }
    })
    .join('');

const only = <T extends Block['t']>(blocks: Block[], t: T): Extract<Block, { t: T }> => {
  const hit = blocks.find((b) => b.t === t);
  if (!hit) throw new Error(`no ${t} block in ${JSON.stringify(blocks)}`);
  return hit as Extract<Block, { t: T }>;
};

describe('parseMarkdown blocks', () => {
  it('keeps ordered numbering and the start number', () => {
    const list = only(parseMarkdown('3. three\n4. four'), 'list');
    expect(list).toMatchObject({ ordered: true, start: 3 });
    expect(list.items.map((i) => text((i.blocks[0] as { children: Inline[] }).children))).toEqual(['three', 'four']);
  });

  it('nests lists instead of flattening and losing the indent', () => {
    const list = only(parseMarkdown('- a\n  - b\n  - c\n- d'), 'list');
    expect(list.items).toHaveLength(2);
    const nested = list.items[0]!.blocks.find((b) => b.t === 'list');
    expect(nested && nested.t === 'list' && nested.items).toHaveLength(2);
  });

  it('lifts task markers into `checked`', () => {
    const list = only(parseMarkdown('- [x] done\n- [ ] todo'), 'list');
    expect(list.items.map((i) => i.checked)).toEqual([true, false]);
    expect(text((list.items[0]!.blocks[0] as { children: Inline[] }).children)).toBe('done');
  });

  it('parses a table with alignment', () => {
    const table = only(parseMarkdown('| a | b |\n|:--|--:|\n| 1 | 2 |\n| 3 | 4 |'), 'table');
    expect(table.align).toEqual(['left', 'right']);
    expect(table.head.map(text)).toEqual(['a', 'b']);
    expect(table.rows.map((r) => r.map(text))).toEqual([['1', '2'], ['3', '4']]);
  });

  it('keeps fenced code verbatim with its language', () => {
    const code = only(parseMarkdown('```bash\nls -la\n  echo "x"\n```'), 'code');
    expect(code).toEqual({ t: 'code', lang: 'bash', code: 'ls -la\n  echo "x"' });
  });

  it('parses quote children, rules and heading levels', () => {
    const blocks = parseMarkdown('## Title\n\n> quoted **bold**\n\n---\n\nbody');
    expect(only(blocks, 'heading').level).toBe(2);
    expect(only(blocks, 'quote').children[0]?.t).toBe('paragraph');
    expect(blocks.some((b) => b.t === 'rule')).toBe(true);
  });
});

describe('parseMarkdown inline', () => {
  it('nests strong/em/del and code', () => {
    const p = only(parseMarkdown('**a _b_** ~~c~~ `d`'), 'paragraph');
    expect(p.children.map((n) => n.t)).toEqual(['strong', 'text', 'del', 'text', 'code']);
  });

  it('turns a soft line break into a space and a hard break into br', () => {
    expect(text(only(parseMarkdown('one\ntwo'), 'paragraph').children)).toBe('one two');
    expect(only(parseMarkdown('one  \ntwo'), 'paragraph').children.map((n) => n.t)).toContain('br');
  });

  it('autolinks a bare URL but not README.md (.md is a country TLD)', () => {
    const url = only(parseMarkdown('see https://example.com/x now'), 'paragraph');
    expect(url.children.find((n) => n.t === 'link')).toMatchObject({ href: 'https://example.com/x' });
    const file = only(parseMarkdown('open README.md and notes.py'), 'paragraph');
    expect(file.children.some((n) => n.t === 'link')).toBe(false);
  });

  it('keeps a file:// link as a link instead of leaking its source', () => {
    const p = only(parseMarkdown('see [bowel.md](file:///Users/me/proj/bowel.md#L3-L9) now'), 'paragraph');
    const link = p.children.find((n) => n.t === 'link');
    expect(link).toMatchObject({ href: 'file:///Users/me/proj/bowel.md#L3-L9' });
    expect(text(p.children)).toBe('see bowel.md now');
  });

  it('never turns a javascript: link into a link', () => {
    const p = only(parseMarkdown('[x](javascript:alert(1))'), 'paragraph');
    expect(p.children.some((n) => n.t === 'link')).toBe(false);
  });

  it('does not render raw HTML', () => {
    const p = only(parseMarkdown('a <script>alert(1)</script> b'), 'paragraph');
    expect(p.children.every((n) => n.t === 'text')).toBe(true);
  });
});

describe('classifyLink', () => {
  it('web links open in the browser', () => {
    expect(classifyLink('https://a.b/c?d=1#e')).toEqual({ kind: 'web', url: 'https://a.b/c?d=1#e' });
    expect(classifyLink('mailto:x@y.z').kind).toBe('web');
  });

  it('file:// links become paths with a line range, decoded', () => {
    expect(classifyLink('file:///Users/me/My%20Docs/a.md#L30-L35')).toEqual({ kind: 'file', path: '/Users/me/My Docs/a.md', line: '30-35' });
    expect(classifyLink('file:///Users/me/a.md#L7')).toEqual({ kind: 'file', path: '/Users/me/a.md', line: '7' });
    expect(classifyLink('file:///Users/me/a.md')).toEqual({ kind: 'file', path: '/Users/me/a.md' });
  });

  it('absolute, relative and ~ paths are files', () => {
    expect(classifyLink('/etc/hosts')).toEqual({ kind: 'file', path: '/etc/hosts' });
    expect(classifyLink('./src/a.ts#L3')).toEqual({ kind: 'file', path: './src/a.ts', line: '3' });
    expect(classifyLink('docs/guide.md')).toEqual({ kind: 'file', path: 'docs/guide.md' });
    expect(classifyLink('README.md')).toEqual({ kind: 'file', path: 'README.md' });
    expect(classifyLink('~/.ssh/config')).toEqual({ kind: 'file', path: '~/.ssh/config' });
  });

  it('unknown schemes and page anchors are inert', () => {
    expect(classifyLink('javascript:alert(1)').kind).toBe('other');
    expect(classifyLink('data:text/html,x').kind).toBe('other');
    expect(classifyLink('#section').kind).toBe('other');
    expect(classifyLink('solco://thing').kind).toBe('other');
  });
});
