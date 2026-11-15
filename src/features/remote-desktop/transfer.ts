// [INPUT]: the Mac's `transfer.*` control messages (`onMessage`), binary chunks from the `transfer` channel (`onData`),
//          and a sender + chunk writer (RdSession wires them to the control and transfer channels).
// [OUTPUT]: `TransferClient` — one clipboard image or file at a time, to the Mac (`upload`) or from it (`download`),
//           as an observable `TransferView` (asking → moving → finishing → done | failed) the Options sheet shows.
// [POS]: The pure flow-control state machine of Remote Desktop's clipboard media (2026-11-15). It reads and writes
//        through small source/sink objects (features/remote-desktop/transfer-device.ts makes the real ones), keeps at
//        most RD_TRANSFER_LIMITS.windowBytes unacknowledged in flight, and drops a transfer that goes quiet for 30 s.
//        Names and contents never reach the view or a log: only kind, byte counts and a stable reason word.
//        No React, no react-native-webrtc and no expo module here.
// [PROTOCOL]: 变更时更新此头部，然后检查 ../CLAUDE.md（如存在）与 contracts/host-v3.ts
import { RD_TRANSFER_LIMITS, type RdMacMessage, type RdTransferKind } from '@/contracts/host-v3';

/** The phone's `transfer.*` messages (features/remote-desktop/protocol.ts builds them). */
export interface TransferSender {
  transferSend(id: string, kind: RdTransferKind, size: number, meta?: { name?: string; mime?: string }): void;
  transferPull(kind: RdTransferKind): void;
  transferReady(id: string): void;
  transferEnd(id: string, bytes: number): void;
  transferAck(id: string, bytes: number): void;
  transferDone(id: string): void;
  transferCancel(id: string): void;
}

/** What goes to the Mac: read in order, any size up to the limit. */
export interface UploadSource {
  size: number;
  name?: string;
  mime?: string;
  read(offset: number, length: number): Promise<Uint8Array>;
  close?(): void;
}

/** Where what comes from the Mac goes: written in order; `finish` makes it usable, `abort` throws it away. */
export interface DownloadSink {
  write(chunk: Uint8Array): Promise<void> | void;
  finish(): Promise<void> | void;
  abort(): void;
}

export interface DownloadOffer {
  id: string;
  kind: RdTransferKind;
  size: number;
  name?: string | undefined;
  mime?: string | undefined;
}

export type TransferStatus = 'asking' | 'moving' | 'finishing' | 'done' | 'failed';
export interface TransferView {
  direction: 'up' | 'down';
  kind: RdTransferKind;
  status: TransferStatus;
  /** Bytes moved so far (acknowledged, for an upload). */
  bytes: number;
  size: number;
  /** A stable word on `failed` (the Mac's reason, or `timeout` / `cancelled`); never content. */
  reason?: string;
}

export interface TransferIO {
  send: TransferSender;
  /** One binary chunk on the transfer channel; false when it cannot go. */
  sendChunk(chunk: Uint8Array): boolean;
  onChange(view: TransferView | null): void;
  /** A transfer that gets nothing for this long is dropped (default 30 s). */
  stallMs?: number;
}

export const STALL_MS = 30_000;

type Active =
  | { dir: 'up'; id: string; kind: RdTransferKind; size: number; source: UploadSource; sent: number; acked: number; endSent: boolean; pumping: boolean; status: TransferStatus }
  | {
      dir: 'down';
      kind: RdTransferKind;
      id: string | null;
      size: number;
      open: (offer: DownloadOffer) => Promise<DownloadSink>;
      sink: DownloadSink | null;
      written: number;
      acked: number;
      got: number;
      endBytes: number | null;
      chain: Promise<void>;
      completing: boolean;
      finished: boolean;
      status: TransferStatus;
    };

const limitFor = (kind: RdTransferKind): number => (kind === 'image' ? RD_TRANSFER_LIMITS.imageBytes : RD_TRANSFER_LIMITS.fileBytes);

/** A name the Mac chose, made safe as a file name here: last path element, no control characters or leading dots, ≤ 100 chars. */
export function safeLocalName(name: string | undefined, fallback = 'file'): string {
  const last = (name ?? '').replace(/\\/g, '/').split('/').pop() ?? '';
  const cleaned = last.replace(/[\u0000-\u001f\u007f:]/g, '').trim().replace(/^\.+/, '');
  return Array.from(cleaned).slice(0, 100).join('') || fallback;
}

let idCounter = 0;
/** `[A-Za-z0-9_-]{1,32}`: what the Mac accepts as a transfer id. */
export function newTransferId(): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `u${idCounter.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export class TransferClient {
  private active: Active | null = null;
  private view: TransferView | null = null;
  private stall: ReturnType<typeof setTimeout> | null = null;
  private lastPct = -1;

  constructor(private readonly io: TransferIO) {}

  /** A transfer is in flight (asking, moving or finishing): another cannot start. */
  get busy(): boolean {
    return this.active !== null;
  }
  get current(): TransferView | null {
    return this.view;
  }

  /** Send `source` to the Mac's clipboard. False when another transfer is in flight. */
  upload(kind: RdTransferKind, source: UploadSource): boolean {
    if (this.active) return false;
    const view = (status: TransferStatus, reason?: string): TransferView => ({ direction: 'up', kind, status, bytes: 0, size: source.size, ...(reason ? { reason } : null) });
    if (source.size <= 0 || source.size > limitFor(kind)) {
      source.close?.();
      this.setView(view('failed', source.size <= 0 ? 'empty' : 'too_large'), true);
      return true;
    }
    const id = newTransferId();
    this.active = { dir: 'up', id, kind, size: source.size, source, sent: 0, acked: 0, endSent: false, pumping: false, status: 'asking' };
    this.setView(view('asking'), true);
    this.arm();
    this.io.send.transferSend(id, kind, source.size, { ...(source.name ? { name: source.name } : null), ...(source.mime ? { mime: source.mime } : null) });
    return true;
  }

  /** Take the Mac's clipboard image or file; `open` makes the sink once the Mac has offered (and told the size). */
  download(kind: RdTransferKind, open: (offer: DownloadOffer) => Promise<DownloadSink>): boolean {
    if (this.active) return false;
    this.active = { dir: 'down', kind, id: null, size: 0, open, sink: null, written: 0, acked: 0, got: 0, endBytes: null, chain: Promise.resolve(), completing: false, finished: false, status: 'asking' };
    this.setView({ direction: 'down', kind, status: 'asking', bytes: 0, size: 0 }, true);
    this.arm();
    this.io.send.transferPull(kind);
    return true;
  }

  /** The person gave up. */
  cancel(): void {
    const a = this.active;
    if (!a) return;
    if (a.id) this.io.send.transferCancel(a.id);
    this.drop(a);
    this.setView(null, true);
  }

  /** The link went away: nothing can be told to the Mac; what was moving fails with `reason`. */
  abort(reason: string): void {
    const a = this.active;
    if (!a) return;
    this.fail(a, reason);
  }

  /** Clear a finished (done or failed) transfer from view. */
  dismiss(): void {
    if (!this.active && this.view) this.setView(null, true);
  }

  onMessage(m: RdMacMessage): void {
    const a = this.active;
    if (!a) return;
    switch (m.type) {
      case 'transfer.refused':
        if (m.id === undefined || m.id === a.id) this.fail(a, m.reason);
        return;
      case 'transfer.offer':
        if (a.dir === 'down' && a.id === null && m.kind === a.kind) void this.onOffer(a, m);
        return;
      case 'transfer.ready':
        if (a.dir === 'up' && m.id === a.id && a.status === 'asking') {
          a.status = 'moving';
          this.arm();
          this.patch(a, { status: 'moving' }, true);
          void this.pump(a);
        }
        return;
      case 'transfer.ack':
        if (a.dir === 'up' && m.id === a.id) {
          a.acked = Math.max(a.acked, Math.min(m.bytes ?? 0, a.size));
          this.arm();
          this.patch(a, { bytes: a.acked }, false);
          void this.pump(a);
        }
        return;
      case 'transfer.done':
        if (a.dir === 'up' && m.id === a.id) {
          this.drop(a);
          this.setView({ direction: 'up', kind: a.kind, status: 'done', bytes: a.size, size: a.size }, true);
        }
        return;
      case 'transfer.end':
        if (a.dir === 'down' && m.id === a.id) {
          a.endBytes = m.bytes ?? a.size;
          a.chain = a.chain.then(() => this.checkComplete(a));
        }
        return;
      default:
        return;
    }
  }

  /** One binary chunk of what the Mac is sending. */
  onData(chunk: Uint8Array): void {
    const a = this.active;
    if (!a || a.dir !== 'down' || !a.sink || a.completing || chunk.length === 0) return;
    a.got += chunk.length;
    if (a.got > a.size) {
      if (a.id) this.io.send.transferCancel(a.id);
      this.fail(a, 'failed');
      return;
    }
    this.arm();
    a.chain = a.chain
      .then(() => {
        if (this.active !== a) return;
        return a.sink?.write(chunk);
      })
      .then(() => {
        if (this.active !== a) return;
        a.written += chunk.length;
        this.patch(a, { bytes: a.written }, false);
        if (a.id && a.written - a.acked >= RD_TRANSFER_LIMITS.windowBytes / 4 && a.written < a.size) {
          a.acked = a.written;
          this.io.send.transferAck(a.id, a.written);
        }
        return this.checkComplete(a);
      })
      .catch(() => {
        if (this.active === a) {
          if (a.id) this.io.send.transferCancel(a.id);
          this.fail(a, 'failed');
        }
      });
  }

  // ---- internals ----

  private async onOffer(a: Extract<Active, { dir: 'down' }>, offer: DownloadOffer): Promise<void> {
    if (offer.size > limitFor(a.kind) || offer.size <= 0) {
      this.io.send.transferCancel(offer.id);
      this.fail(a, 'too_large');
      return;
    }
    a.id = offer.id;
    a.size = offer.size;
    this.patch(a, { size: offer.size }, true);
    let sink: DownloadSink;
    try {
      sink = await a.open(offer);
    } catch {
      if (this.active === a) {
        this.io.send.transferCancel(offer.id);
        this.fail(a, 'failed');
      }
      return;
    }
    if (this.active !== a) {
      sink.abort();
      return;
    }
    a.sink = sink;
    a.status = 'moving';
    this.arm();
    this.patch(a, { status: 'moving' }, true);
    this.io.send.transferReady(offer.id);
  }

  private async checkComplete(a: Extract<Active, { dir: 'down' }>): Promise<void> {
    if (this.active !== a || a.completing || a.endBytes === null || a.written < a.endBytes) return;
    a.completing = true;
    a.status = 'finishing';
    this.patch(a, { status: 'finishing' }, true);
    if (a.written !== a.size || !a.sink || !a.id) {
      if (a.id) this.io.send.transferCancel(a.id);
      this.fail(a, 'failed');
      return;
    }
    try {
      await a.sink.finish();
    } catch {
      if (this.active === a) {
        this.io.send.transferCancel(a.id);
        this.fail(a, 'failed');
      }
      return;
    }
    a.finished = true;
    if (this.active !== a) return;
    this.io.send.transferDone(a.id);
    const done = a;
    this.drop(a);
    this.setView({ direction: 'down', kind: done.kind, status: 'done', bytes: done.size, size: done.size }, true);
  }

  private async pump(a: Extract<Active, { dir: 'up' }>): Promise<void> {
    if (a.pumping || a.status !== 'moving') return;
    a.pumping = true;
    try {
      while (this.active === a && a.sent < a.size && a.sent - a.acked < RD_TRANSFER_LIMITS.windowBytes) {
        const want = Math.min(RD_TRANSFER_LIMITS.chunkBytes, a.size - a.sent);
        const chunk = await a.source.read(a.sent, want);
        if (this.active !== a) return;
        if (chunk.length === 0 || !this.io.sendChunk(chunk)) {
          this.io.send.transferCancel(a.id);
          this.fail(a, chunk.length === 0 ? 'failed' : 'no_channel');
          return;
        }
        a.sent += chunk.length;
        this.arm();
      }
      if (this.active === a && a.sent >= a.size && !a.endSent) {
        a.endSent = true;
        a.status = 'finishing';
        this.patch(a, { status: 'finishing' }, true);
        this.io.send.transferEnd(a.id, a.size);
      }
    } catch {
      if (this.active === a) {
        this.io.send.transferCancel(a.id);
        this.fail(a, 'failed');
      }
    } finally {
      a.pumping = false;
    }
  }

  /** End `a` with a failure (telling nobody: callers that must tell the Mac do so before). */
  private fail(a: Active, reason: string): void {
    if (this.active !== a) return;
    this.drop(a);
    this.setView({ direction: a.dir, kind: a.kind, status: 'failed', bytes: this.view?.bytes ?? 0, size: a.size || (this.view?.size ?? 0), reason }, true);
  }

  private drop(a: Active): void {
    if (this.active === a) this.active = null;
    if (this.stall) clearTimeout(this.stall);
    this.stall = null;
    if (a.dir === 'up') a.source.close?.();
    else if (!a.finished) a.sink?.abort();
  }

  private arm(): void {
    if (this.stall) clearTimeout(this.stall);
    this.stall = setTimeout(() => {
      const a = this.active;
      if (!a) return;
      if (a.id) this.io.send.transferCancel(a.id);
      this.fail(a, 'timeout');
    }, this.io.stallMs ?? STALL_MS);
  }

  private patch(a: Active, change: Partial<TransferView>, force: boolean): void {
    if (this.active !== a || !this.view) return;
    this.setView({ ...this.view, ...change }, force);
  }

  /** Progress is passed on at whole percents only; any other change at once. */
  private setView(view: TransferView | null, force: boolean): void {
    this.view = view;
    if (view && !force && view.size > 0) {
      const pct = Math.floor((view.bytes / view.size) * 100);
      if (pct === this.lastPct) return;
      this.lastPct = pct;
    } else {
      this.lastPct = -1;
    }
    this.io.onChange(view);
  }
}
