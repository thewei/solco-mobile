import { describe, expect, it } from 'vitest';

import type { ChatTurn } from '@/contracts/host-v3';
import { conversationMarkdown, searchTurns, turnText } from '@/features/chat/session-export';

const turns: ChatTurn[] = [
  { user: true, text: 'Fix the parser' },
  {
    user: false,
    narration: 'Fixed it.',
    thinking: 'private chain of thought',
    steps: [
      { kind: 'thinking', text: 'hmm' },
      { kind: 'tool', toolName: 'bash', toolInput: 'cat .env', toolOutput: 'TOKEN=secret' },
      { kind: 'narration', text: 'I found the bug.' },
      { kind: 'narration', text: 'Fixed it.' },
    ],
  },
  { user: true, text: 'Thanks' },
];

describe('what a past conversation says', () => {
  it('keeps the user’s words and the agent’s replies, never thinking or tool output', () => {
    expect(turnText(turns[0]!)).toBe('Fix the parser');
    expect(turnText(turns[1]!)).toBe('I found the bug.\n\nFixed it.');
    expect(turnText({ user: false, narration: ' Only narration ' })).toBe('Only narration');
  });

  it('searches the spoken words, case-insensitively, and keeps everything for an empty search', () => {
    expect(searchTurns(turns, 'PARSER')).toEqual([turns[0]]);
    expect(searchTurns(turns, 'secret')).toEqual([]);
    expect(searchTurns(turns, '  ')).toHaveLength(3);
  });

  it('exports Markdown without tool output', () => {
    const md = conversationMarkdown('Fix the parser', turns);
    expect(md).toBe('# Fix the parser\n\n## You\n\nFix the parser\n\n## Agent\n\nI found the bug.\n\nFixed it.\n\n## You\n\nThanks\n');
    expect(md).not.toContain('secret');
  });
});
