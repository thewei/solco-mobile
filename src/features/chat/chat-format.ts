// [INPUT]: raw Markdown strings or composer draft text.
// [OUTPUT]: pure parsing/matching helpers for native Chat & Composer: `matchComposerTrigger`, `shortModelName`.
// [POS]: Pure TS utilities shared by `src/components/chat/*` and testable in Vitest without React Native imports.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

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

/** Model name for a narrow chip: vendor prefix and release-channel suffix dropped, cut to `max` characters. Twin of solco `shortenModelName`. */
export function shortenModelName(name: string, max = 12): string {
  let n = name.trim();
  const lower = () => n.toLowerCase();
  for (const prefix of ['claude-', 'gemini-', 'anthropic/', 'openai/', 'google/']) {
    if (lower().startsWith(prefix)) n = n.slice(prefix.length);
  }
  for (const suffix of ['-latest', '-preview']) {
    if (lower().endsWith(suffix)) n = n.slice(0, n.length - suffix.length);
  }
  const chars = Array.from(n);
  return chars.length <= max ? n : `${chars.slice(0, max - 1).join('')}…`;
}

/** A thinking-effort label cut to a few letters for a narrow chip. */
export function effortShortLabel(label: string): string {
  switch (label.trim().toLowerCase()) {
    case 'minimal':
      return 'Min';
    case 'medium':
      return 'Med';
    case 'extra high':
    case 'extra-high':
    case 'xhigh':
      return 'XHigh';
  }
  const chars = Array.from(label);
  return chars.length > 5 ? `${chars.slice(0, 4).join('')}…` : label;
}

export type EffortTone = 'subtle' | 'accent' | 'success' | 'attention';

/**
 * How hard the model thinks, as a colour for the effort glyph: grey for the lightest, accent for medium, green for
 * high, amber for the top tier. An icon-only chip still says "low / medium / high / max" at a glance.
 */
export function effortTone(label: string): EffortTone {
  const l = label.toLowerCase();
  if (/xhigh|extra|max|ultra/.test(l)) return 'attention';
  if (l.includes('high')) return 'success';
  if (l.includes('med')) return 'accent';
  return 'subtle';
}

export interface TurnToolStep {
  name: string;
  input?: string;
  output?: string;
  isError?: boolean;
  done?: boolean;
}

export type TurnSegment =
  | { kind: 'thinking'; at: number; items: string[] }
  | { kind: 'tools'; at: number; items: TurnToolStep[] }
  | { kind: 'agents'; at: number; ids: string[] }
  | { kind: 'text'; at: number; text: string };

export interface TurnSegmentInput {
  thinking?: string;
  narration?: string;
  text?: string;
  tools?: readonly { name: string; input?: string; output?: string; isError?: boolean }[];
  steps?: readonly {
    kind: string;
    text?: string;
    toolName?: string;
    toolInput?: string;
    toolOutput?: string;
    toolError?: boolean;
    toolDone?: boolean;
    subagentIds?: readonly string[];
  }[];
}

/**
 * Projects an assistant turn into chronological segments, aggregating ONLY
 * consecutive same-kind steps while strictly keeping Thinking and Tool calls
 * in separate segments (1:1 with desktop buildChatTurnSegments & Web turn.tsx).
 */
export function buildTurnSegments(turn: TurnSegmentInput, knownSubagents?: ReadonlySet<string>): TurnSegment[] {
  const out: TurnSegment[] = [];

  if (!turn.steps || turn.steps.length === 0) {
    if (turn.thinking?.trim()) {
      out.push({ kind: 'thinking', at: 0, items: [turn.thinking.trim()] });
    }
    if (turn.tools && turn.tools.length > 0) {
      out.push({
        kind: 'tools',
        at: 1,
        items: turn.tools.map((t) => ({
          name: t.name,
          input: t.input,
          output: t.output,
          isError: t.isError,
          done: true,
        })),
      });
    }
    const prose = turn.narration?.trim() || turn.text?.trim() || '';
    if (prose) {
      out.push({ kind: 'text', at: 2, text: prose });
    }
    return out;
  }

  let curThink: Extract<TurnSegment, { kind: 'thinking' }> | null = null;
  let curTools: Extract<TurnSegment, { kind: 'tools' }> | null = null;
  let curAgents: Extract<TurnSegment, { kind: 'agents' }> | null = null;
  let hasThink = false;
  let hasText = false;

  turn.steps.forEach((step, idx) => {
    const isTool = step.kind === 'tool' || Boolean(step.toolName);
    const spawned = isTool
      ? (step.subagentIds ?? []).filter((id) => Boolean(id) && (!knownSubagents || knownSubagents.has(id)))
      : [];

    if (spawned.length > 0) {
      curThink = null;
      curTools = null;
      if (!curAgents) {
        curAgents = { kind: 'agents', at: idx, ids: [] };
        out.push(curAgents);
      }
      for (const id of spawned) {
        if (!curAgents.ids.includes(id)) curAgents.ids.push(id);
      }
      return;
    }

    if (step.kind === 'thinking') {
      curTools = null;
      curAgents = null;
      const txt = step.text?.trim() ?? '';
      if (!txt) return;
      hasThink = true;
      if (!curThink) {
        curThink = { kind: 'thinking', at: idx, items: [] };
        out.push(curThink);
      }
      curThink.items.push(txt);
      return;
    }

    if (isTool) {
      curThink = null;
      curAgents = null;
      if (!curTools) {
        curTools = { kind: 'tools', at: idx, items: [] };
        out.push(curTools);
      }
      curTools.items.push({
        name: step.toolName || step.kind,
        input: step.toolInput,
        output: step.toolOutput,
        isError: step.toolError,
        done: step.toolDone,
      });
      return;
    }

    curThink = null;
    curTools = null;
    curAgents = null;
    const txt = step.text?.trim() ?? '';
    if (txt) {
      hasText = true;
      out.push({ kind: 'text', at: idx, text: txt });
    }
  });

  if (!hasThink && turn.thinking?.trim()) {
    out.unshift({ kind: 'thinking', at: -1, items: [turn.thinking.trim()] });
  }
  if (!hasText) {
    const prose = turn.narration?.trim() || turn.text?.trim() || '';
    if (prose) {
      out.push({ kind: 'text', at: turn.steps.length, text: prose });
    }
  }
  return out;
}

export function toolCategory(name: string): 'plan' | 'agent' | 'web' | 'edit' | 'read' | 'search' | 'command' | 'step' {
  const lower = name.toLowerCase();
  if (/todo|plan|update_steps/.test(lower)) return 'plan';
  if (/^(wait|close|resume)_agent$|^manage_task$|^define_subagent$|^manage_subagents$/.test(lower)) return 'step';
  if (/^(swarm|run_workflow)$|task|agent|dispatch|spawn/.test(lower)) return 'agent';
  if (/web|fetch|http|browse/.test(lower)) return 'web';
  if (/edit|write|patch|apply|replace|delete/.test(lower)) return 'edit';
  if (/read|view|\bcat\b|open/.test(lower)) return 'read';
  if (/grep|glob|search|find|list|\bls\b/.test(lower)) return 'search';
  if (/bash|command|exec|shell|terminal|run|cmd/.test(lower)) return 'command';
  return 'step';
}

const TOOL_VERB: Record<ReturnType<typeof toolCategory>, string> = {
  read: 'Read',
  search: 'Searched',
  edit: 'Edited',
  command: 'Ran',
  web: 'Fetched',
  agent: 'Delegated',
  plan: 'Updated',
  step: 'Used',
};

const TARGET_KEYS = ['command', 'cmd', 'file_path', 'filepath', 'target_file', 'path', 'pattern', 'query', 'url', 'description'] as const;

/** What one tool call acted on, short enough for a folded row: the command's first line, a file's name, the pattern searched. */
export function toolTarget(tool: Pick<TurnToolStep, 'name' | 'input'>): string {
  const raw = tool.input?.trim();
  if (!raw) return '';
  let value = raw;
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const key = TARGET_KEYS.find((k) => typeof parsed[k] === 'string' && (parsed[k] as string).trim());
      if (key) value = parsed[key] as string;
    } catch {
      // not JSON after all: the text is the target
    }
  }
  value = (value.trim().split('\n')[0] ?? '').trim();
  const category = toolCategory(tool.name);
  if ((category === 'read' || category === 'edit') && value.includes('/')) value = value.replace(/\/+$/, '').split('/').pop() || value;
  return value.length > 56 ? `${value.slice(0, 55)}…` : value;
}

export function toolGroupSummary(tools: readonly TurnToolStep[]): string {
  if (tools.length === 0) return '';
  if (tools.length === 1) {
    const target = toolTarget(tools[0]!);
    return target ? `${TOOL_VERB[toolCategory(tools[0]!.name)]} ${target}` : `1 tool call · ${tools[0]!.name}`;
  }
  const order: { verb: string; count: number }[] = [];
  const index = new Map<string, number>();
  for (const t of tools) {
    const verb = TOOL_VERB[toolCategory(t.name)];
    const i = index.get(verb);
    if (i !== undefined) {
      order[i]!.count += 1;
    } else {
      index.set(verb, order.length);
      order.push({ verb, count: 1 });
    }
  }
  const summary = order
    .slice(0, 3)
    .map((x) => (x.count > 1 ? `${x.verb} ×${x.count}` : x.verb))
    .join(', ');
  return `${tools.length} tool calls · ${summary}`;
}

export function formatContextTokens(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  }
  if (n >= 1_000) {
    return `${Math.round(n / 1_000)}k`;
  }
  return String(n);
}

export function contextLevel(fraction: number): '' | 'warn' | 'full' {
  if (fraction >= 0.9) return 'full';
  if (fraction >= 0.7) return 'warn';
  return '';
}

export function catalogHasCompact(commands?: readonly { name: string; insert: string }[]): boolean {
  if (!commands) return false;
  return commands.some(
    (c) => c.name.trim().toLowerCase() === '/compact' || c.insert.trim().toLowerCase() === '/compact',
  );
}
