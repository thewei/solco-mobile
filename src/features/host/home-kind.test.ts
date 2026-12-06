// [INPUT]: hand-built tree panes.
// [OUTPUT]: pins the Chats tab's Terminal and Service lists (what counts, the filters, the search).
// [POS]: Pure model test beside home-kind.ts.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { describe, expect, it } from 'vitest';

import type { TreePane, TreeWorkspace } from '@/contracts/host-v3';
import type { FlatPane } from '@/features/host/pane-model';
import { groupByWorkspace, kindEmptyText, serviceRows, terminalRows } from '@/features/host/home-kind';

const ws = (id: string, label: string): TreeWorkspace => ({ id, label, status: 'idle', tabs: [] });
const solco = ws('w1', 'solco');
const mobile = ws('w2', 'solco-mobile');
const flat = (workspace: TreeWorkspace, pane: TreePane): FlatPane => ({ pane, workspace, tabLabel: 'main' });
const svc = (id: string, title: string, detail: string) => ({ kind: 'service', id, title, detail, state: 'running' });

const panes: FlatPane[] = [
  flat(solco, { paneId: 'a', terminalId: 'ta', agent: { provider: 'claude', status: 'idle', background: [{ kind: 'subagent', id: 's', title: 'Explore', state: 'done' }, svc('svc:a', 'node', ':3000')] } }),
  flat(solco, { paneId: 'sh1', terminalId: 't1', label: 'zsh', cwd: '/work/solco', background: [svc('svc:sh1', 'vite', ':5173')] }),
  flat(mobile, { paneId: 'sh2', terminalId: 't2', label: 'build', cwd: '/work/solco-mobile' }),
];

describe('terminalRows', () => {
  it('lists the panes that run no agent, in the tree order', () => {
    expect(terminalRows(panes).map((r) => r.pane.paneId)).toEqual(['sh1', 'sh2']);
  });
  it('filters by Workspace and by title or folder', () => {
    expect(terminalRows(panes, { workspaceId: 'w2' }).map((r) => r.pane.paneId)).toEqual(['sh2']);
    expect(terminalRows(panes, { query: 'BUILD' }).map((r) => r.pane.paneId)).toEqual(['sh2']);
    expect(terminalRows(panes, { query: '/work/solco-m' }).map((r) => r.pane.paneId)).toEqual(['sh2']);
  });
});

describe('serviceRows', () => {
  it('lists the service beside an agent and the one in a plain terminal, never a sub-agent', () => {
    expect(serviceRows(panes).map((r) => r.service.id)).toEqual(['svc:a', 'svc:sh1']);
  });
  it('filters by Workspace and by process, port or Workspace words', () => {
    expect(serviceRows(panes, { workspaceId: 'w2' })).toEqual([]);
    expect(serviceRows(panes, { query: 'vite' }).map((r) => r.service.id)).toEqual(['svc:sh1']);
    expect(serviceRows(panes, { query: ':3000' }).map((r) => r.service.id)).toEqual(['svc:a']);
  });
});

describe('kindEmptyText', () => {
  it('tells an empty list from a list the filters emptied', () => {
    expect(kindEmptyText('terminal', false).title).toBe('No terminals open');
    expect(kindEmptyText('service', true).title).toBe('No services match');
  });
});

describe('groupByWorkspace', () => {
  it('puts each Workspace once, in the order its first row appears, keeping the row order inside', () => {
    const rows = [
      flat(mobile, { paneId: 'm1', terminalId: 'tm1' }),
      flat(solco, { paneId: 's1', terminalId: 'ts1' }),
      flat(mobile, { paneId: 'm2', terminalId: 'tm2' }),
    ];
    const groups = groupByWorkspace(rows, (row) => row.workspace);
    expect(groups.map((g) => [g.workspace.id, g.rows.map((r) => r.pane.paneId)])).toEqual([['w2', ['m1', 'm2']], ['w1', ['s1']]]);
  });
  it('is empty for no rows', () => {
    expect(groupByWorkspace([], (row: FlatPane) => row.workspace)).toEqual([]);
  });
});
