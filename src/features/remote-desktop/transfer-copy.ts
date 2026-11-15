// [INPUT]: a TransferView (features/remote-desktop/transfer.ts).
// [OUTPUT]: `transferLine(view)` — the one line the transfer bar shows; `TRANSFER_FAILURE` — reason word → copy.
// [POS]: Presentation constants only. Kind and size only — never a file name or content.
// [PROTOCOL]: 变更时更新此头部
import type { TransferView } from './transfer';

export const TRANSFER_FAILURE: Record<string, string> = {
  view_only: 'Needs a Full Control session.',
  busy: 'The Mac is already moving something.',
  too_large: 'Too large (images up to 8 MB, files up to 50 MB).',
  empty: 'Nothing like that on the clipboard.',
  unsupported: 'This Mac cannot do that. Update Solco on the Mac.',
  bad_content: 'The Mac cannot read that image.',
  no_channel: 'The link cannot carry files right now. Try again.',
  link: 'The connection dropped.',
  timeout: 'It stopped moving, so it was cancelled.',
  cancelled: 'Cancelled.',
  failed: 'It did not finish.',
};

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function transferLine(v: TransferView): string {
  const what = v.kind === 'image' ? 'image' : 'file';
  const pct = v.size > 0 ? Math.min(100, Math.floor((v.bytes / v.size) * 100)) : 0;
  switch (v.status) {
    case 'asking':
      return v.direction === 'up' ? `Asking the Mac to take the ${what}…` : `Asking the Mac for its ${what}…`;
    case 'moving':
      return `${v.direction === 'up' ? 'Sending' : 'Receiving'} ${what} · ${pct}%`;
    case 'finishing':
      return v.direction === 'up' ? `Putting the ${what} on the Mac's clipboard…` : `Saving the ${what}…`;
    case 'done':
      if (v.direction === 'up') return `The ${what} is on the Mac's clipboard (${formatBytes(v.size)}).`;
      return v.kind === 'image' ? `The Mac's image is on your clipboard (${formatBytes(v.size)}).` : `The file is ready (${formatBytes(v.size)}).`;
    case 'failed':
      return TRANSFER_FAILURE[v.reason ?? 'failed'] ?? TRANSFER_FAILURE.failed!;
  }
}
