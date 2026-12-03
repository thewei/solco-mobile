// [INPUT]: raw Markdown text (assistant prose, Feedback task/ask text).
// [OUTPUT]: `parseMarkdown` → a small block/inline tree (headings, paragraphs, fenced code, quotes, nested ordered/bullet/task
//           lists, tables, rules; bold/italic/strike/code/links/images), and `classifyLink` → web | file | other.
// [POS]: Pure TS (markdown-it, no React Native) so Vitest covers it; `components/chat/native-markdown.tsx` only draws this tree.
//        markdown-it owns the grammar (CommonMark + tables + strikethrough + autolinks); nothing here re-implements it.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import MarkdownIt from 'markdown-it';

type Token = ReturnType<MarkdownIt['parse']>[number];

export type Align = 'left' | 'center' | 'right' | null;

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  | { t: 'strong' | 'em' | 'del'; children: Inline[] }
  | { t: 'link'; href: string; children: Inline[] }
  | { t: 'image'; alt: string; src: string }
  | { t: 'br' };

export interface ListItem {
  /** Set for `- [ ]` / `- [x]` items. */
  checked?: boolean;
  blocks: Block[];
}

export type Block =
  | { t: 'heading'; level: number; children: Inline[] }
  | { t: 'paragraph'; children: Inline[] }
  | { t: 'code'; lang: string; code: string }
  | { t: 'quote'; children: Block[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: 'rule' };

export type LinkTarget =
  | { kind: 'web'; url: string }
  | { kind: 'file'; path: string; line?: string }
  | { kind: 'other' };

// `fuzzyLink` off: ".md" and ".py" are country TLDs, so "README.md" would otherwise become a web link.
const md = new MarkdownIt({ html: false, linkify: true, breaks: false, typographer: false });
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });
// markdown-it refuses `file:` links outright, and they would come back as source text. Agents write local files that way, and
// classifyLink decides what a link may do, so only the script schemes are refused here.
md.validateLink = (url) => !/^\s*(javascript|vbscript):/i.test(url);

// ─── inline ──────────────────────────────────────────────────────────────────────────

function attr(token: Token, name: string): string {
  return token.attrGet(name) ?? '';
}

function parseInline(tokens: Token[]): Inline[] {
  const root: Inline[] = [];
  const stack: { node: Extract<Inline, { children: Inline[] }>; out: Inline[] }[] = [];
  const out = () => (stack.length > 0 ? stack[stack.length - 1]!.node.children : root);
  const open = (node: Extract<Inline, { children: Inline[] }>) => {
    out().push(node);
    stack.push({ node, out: node.children });
  };

  for (const token of tokens) {
    switch (token.type) {
      case 'text':
      case 'html_inline':
        if (token.content) out().push({ t: 'text', text: token.content });
        break;
      case 'code_inline':
        out().push({ t: 'code', text: token.content });
        break;
      // A soft break is a space (CommonMark); only a deliberate two-space / backslash break is a line break.
      case 'softbreak':
        out().push({ t: 'text', text: ' ' });
        break;
      case 'hardbreak':
        out().push({ t: 'br' });
        break;
      case 'strong_open':
        open({ t: 'strong', children: [] });
        break;
      case 'em_open':
        open({ t: 'em', children: [] });
        break;
      case 's_open':
        open({ t: 'del', children: [] });
        break;
      case 'link_open':
        open({ t: 'link', href: attr(token, 'href'), children: [] });
        break;
      case 'strong_close':
      case 'em_close':
      case 's_close':
      case 'link_close':
        stack.pop();
        break;
      case 'image':
        out().push({ t: 'image', alt: token.content || token.children?.map((c) => c.content).join('') || '', src: attr(token, 'src') });
        break;
      default:
        break;
    }
  }
  return root;
}

// ─── blocks ──────────────────────────────────────────────────────────────────────────

const HEADING = /^h([1-6])$/;
const TASK = /^\[( |x|X)\]\s+/;

function closeIndex(tokens: Token[], from: number, openType: string, closeType: string): number {
  let depth = 0;
  for (let i = from; i < tokens.length; i += 1) {
    if (tokens[i]!.type === openType) depth += 1;
    else if (tokens[i]!.type === closeType) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

function parseCells(tokens: Token[], from: number, to: number): { cells: Inline[][]; align: Align[] }[] {
  const rows: { cells: Inline[][]; align: Align[] }[] = [];
  let row: { cells: Inline[][]; align: Align[] } | null = null;
  for (let i = from; i < to; i += 1) {
    const token = tokens[i]!;
    if (token.type === 'tr_open') row = { cells: [], align: [] };
    else if (token.type === 'tr_close' && row) {
      rows.push(row);
      row = null;
    } else if ((token.type === 'th_open' || token.type === 'td_open') && row) {
      const style = attr(token, 'style');
      row.align.push(/text-align:(left|center|right)/.exec(style)?.[1] as Align | undefined ?? null);
      row.cells.push(parseInline(tokens[i + 1]?.children ?? []));
    }
  }
  return rows;
}

function parseListItem(tokens: Token[], from: number, to: number): ListItem {
  const blocks = parseBlocks(tokens, from, to);
  const first = blocks[0];
  // `- [ ] todo` arrives as paragraph text starting "[ ] "; lift the marker out into `checked`.
  if (first?.t === 'paragraph' && first.children[0]?.t === 'text') {
    const lead = first.children[0];
    const match = TASK.exec(lead.text);
    if (match) {
      lead.text = lead.text.slice(match[0].length);
      return { checked: match[1] !== ' ', blocks };
    }
  }
  return { blocks };
}

function parseBlocks(tokens: Token[], from = 0, to = tokens.length): Block[] {
  const blocks: Block[] = [];
  let i = from;
  while (i < to) {
    const token = tokens[i]!;
    const heading = HEADING.exec(token.tag);
    switch (token.type) {
      case 'heading_open':
        blocks.push({ t: 'heading', level: Number(heading?.[1] ?? 2), children: parseInline(tokens[i + 1]?.children ?? []) });
        i = closeIndex(tokens, i, 'heading_open', 'heading_close') + 1;
        break;
      case 'paragraph_open':
        blocks.push({ t: 'paragraph', children: parseInline(tokens[i + 1]?.children ?? []) });
        i = closeIndex(tokens, i, 'paragraph_open', 'paragraph_close') + 1;
        break;
      case 'fence':
        blocks.push({ t: 'code', lang: token.info.trim().split(/\s+/)[0] ?? '', code: token.content.replace(/\n$/, '') });
        i += 1;
        break;
      case 'code_block':
        blocks.push({ t: 'code', lang: '', code: token.content.replace(/\n$/, '') });
        i += 1;
        break;
      case 'hr':
        blocks.push({ t: 'rule' });
        i += 1;
        break;
      case 'blockquote_open': {
        const end = closeIndex(tokens, i, 'blockquote_open', 'blockquote_close');
        blocks.push({ t: 'quote', children: parseBlocks(tokens, i + 1, end) });
        i = end + 1;
        break;
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const ordered = token.type === 'ordered_list_open';
        const closeType = ordered ? 'ordered_list_close' : 'bullet_list_close';
        const end = closeIndex(tokens, i, token.type, closeType);
        const items: ListItem[] = [];
        let j = i + 1;
        while (j < end) {
          if (tokens[j]!.type === 'list_item_open') {
            const itemEnd = closeIndex(tokens, j, 'list_item_open', 'list_item_close');
            items.push(parseListItem(tokens, j + 1, itemEnd));
            j = itemEnd + 1;
          } else {
            j += 1;
          }
        }
        blocks.push({ t: 'list', ordered, start: ordered ? Number(attr(token, 'start') || 1) : 1, items });
        i = end + 1;
        break;
      }
      case 'table_open': {
        const end = closeIndex(tokens, i, 'table_open', 'table_close');
        const rows = parseCells(tokens, i, end);
        const [head, ...body] = rows;
        blocks.push({ t: 'table', align: head?.align ?? [], head: head?.cells ?? [], rows: body.map((r) => r.cells) });
        i = end + 1;
        break;
      }
      default:
        i += 1;
        break;
    }
  }
  return blocks;
}

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(md.parse(source.replace(/\r\n/g, '\n'), {}));
}

// ─── links ───────────────────────────────────────────────────────────────────────────

/** `#L30` / `#L30-L35` / `#30` → "30" / "30-35". */
function lineOf(fragment: string): string | undefined {
  const match = /^#?L?(\d+)(?:-L?(\d+))?$/.exec(fragment);
  if (!match) return undefined;
  return match[2] ? `${match[1]}-${match[2]}` : match[1];
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * What a link points at. Agents write local files as `file:///abs/path#L3-L9`, as an absolute or relative path, or as `~/x`;
 * those must never show up as source text or be handed to the OS as a URL.
 */
export function classifyLink(href: string): LinkTarget {
  const raw = href.trim();
  if (/^(https?:|mailto:|tel:)/i.test(raw)) return { kind: 'web', url: raw };
  if (/^file:\/\//i.test(raw)) {
    const rest = raw.replace(/^file:\/\/(localhost)?/i, '');
    const hash = rest.indexOf('#');
    const line = hash >= 0 ? lineOf(rest.slice(hash)) : undefined;
    const path = safeDecode(hash >= 0 ? rest.slice(0, hash) : rest);
    return line ? { kind: 'file', path, line } : { kind: 'file', path };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return { kind: 'other' }; // javascript:, data:, custom schemes: inert
  if (/^(\/|\.{1,2}\/|~\/)/.test(raw) || /^[^\s:#]+\.[A-Za-z0-9]{1,8}(#.*)?$/.test(raw) || /^[^\s:#]+\/[^\s:]*$/.test(raw)) {
    const hash = raw.indexOf('#');
    const line = hash >= 0 ? lineOf(raw.slice(hash)) : undefined;
    const path = safeDecode(hash >= 0 ? raw.slice(0, hash) : raw);
    return line ? { kind: 'file', path, line } : { kind: 'file', path };
  }
  return { kind: 'other' };
}
