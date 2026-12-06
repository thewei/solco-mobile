// [INPUT]: the flattened tree panes, the chosen Workspace and the search words.
// [OUTPUT]: HOME_KINDS / HomeKind (what the Chats tab lists: agents, terminals or services), terminalRows (the panes that
//           run no agent), serviceRows (every service the tree reports — beside an agent or in a plain terminal),
//           groupByWorkspace (the rows of a list under their Workspace, in the tree's order, for the foldable shelves),
//           kindEmptyText (the empty line of each kind).
// [POS]: Pure model of the Chats tab's Type filter, the phone's twin of the desktop sidebar's Agents / Terminal / Services
//        views (Terminal = panes without an agent; Services = what listens on a port, grouped by Workspace). No IO, no state.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import type { TreeBackground, TreeWorkspace } from '@/contracts/host-v3';
import { paneTitle, type FlatPane } from '@/features/host/pane-model';

export const HOME_KINDS = ['agents', 'terminal', 'service'] as const;
export type HomeKind = (typeof HOME_KINDS)[number];

export const HOME_KIND_LABEL: Record<HomeKind, string> = { agents: 'Agents', terminal: 'Terminal', service: 'Service' };

export interface ServiceRow {
  /** The pane that serves it: opening the row opens this pane's terminal. */
  item: FlatPane;
  service: TreeBackground;
}

const inWorkspace = (item: FlatPane, workspaceId: string | undefined) => !workspaceId || item.workspace.id === workspaceId;

/** Panes that run no agent, in the tree's order, after the Workspace filter and the search words (title or folder). */
export function terminalRows(panes: readonly FlatPane[], { workspaceId, query = '' }: { workspaceId?: string; query?: string } = {}): FlatPane[] {
  const words = query.trim().toLowerCase();
  return panes
    .filter((item) => !item.pane.agent && inWorkspace(item, workspaceId))
    .filter((item) => !words || `${paneTitle(item.pane)} ${item.pane.cwd ?? ''}`.toLowerCase().includes(words));
}

/** Every `service` the tree reports, in the tree's order, filtered like the terminals (the words match the process, its ports and the Workspace). */
export function serviceRows(panes: readonly FlatPane[], { workspaceId, query = '' }: { workspaceId?: string; query?: string } = {}): ServiceRow[] {
  const words = query.trim().toLowerCase();
  return panes
    .filter((item) => inWorkspace(item, workspaceId))
    .flatMap((item) =>
      [...(item.pane.agent?.background ?? []), ...(item.pane.background ?? [])]
        .filter((entry) => entry.kind === 'service')
        .map((service) => ({ item, service })),
    )
    .filter(({ item, service }) => !words || `${service.title} ${service.detail ?? ''} ${item.workspace.label}`.toLowerCase().includes(words));
}

export interface WorkspaceGroup<T> {
  workspace: TreeWorkspace;
  rows: T[];
}

/** Rows under their Workspace, groups and rows in the tree's order (a row list is already in it); a Workspace with no row has no group. */
export function groupByWorkspace<T>(rows: readonly T[], workspaceOf: (row: T) => TreeWorkspace): WorkspaceGroup<T>[] {
  const groups = new Map<string, WorkspaceGroup<T>>();
  for (const row of rows) {
    const workspace = workspaceOf(row);
    const group = groups.get(workspace.id);
    if (group) group.rows.push(row);
    else groups.set(workspace.id, { workspace, rows: [row] });
  }
  return [...groups.values()];
}

export function kindEmptyText(kind: HomeKind, filtered: boolean): { title: string; text: string } {
  const hint = filtered ? 'Try another word, or clear the workspace filter.' : '';
  if (kind === 'terminal') return filtered ? { title: 'No terminals match', text: hint } : { title: 'No terminals open', text: 'Plain shells running on your computer show up here.' };
  return filtered ? { title: 'No services match', text: hint } : { title: 'No services running', text: 'A dev server or anything else listening on a port shows up here.' };
}
