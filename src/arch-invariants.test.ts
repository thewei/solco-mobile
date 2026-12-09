import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

const SRC_ROOT = join(import.meta.dirname);

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === '__fixtures__' || entry === 'generated') continue;
      out.push(...walkTs(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const sourceFiles = walkTs(SRC_ROOT).map((abs) => {
  const raw = readFileSync(abs, 'utf8');
  return {
    rel: relative(SRC_ROOT, abs).replace(/\\/g, '/'),
    code: raw,
    noComments: stripComments(raw),
  };
});

describe('architecture invariants', () => {
  it('restricts react-native-webrtc imports/requires to rd-native.ts and p2p-native.ts', () => {
    const owners = new Set(['lib/rd-native.ts', 'lib/p2p-native.ts']);
    const violators = sourceFiles
      .filter((f) => /['"]react-native-webrtc['"]/.test(f.noComments) && !owners.has(f.rel))
      .map((f) => f.rel);
    expect(violators).toEqual([]);
  });

  it('restricts solco-pinned-transport binding to lib/pinned-transport-native.ts', () => {
    const owners = new Set(['lib/pinned-transport-native.ts']);
    const violators = sourceFiles
      .filter((f) => /['"]solco-pinned-transport['"]/.test(f.noComments) && !owners.has(f.rel))
      .map((f) => f.rel);
    expect(violators).toEqual([]);
  });

  it('restricts solco-foreground-service binding to lib/foreground-service-native.ts', () => {
    const owners = new Set(['lib/foreground-service-native.ts']);
    const violators = sourceFiles
      .filter((f) => /['"]solco-foreground-service['"]/.test(f.noComments) && !owners.has(f.rel))
      .map((f) => f.rel);
    expect(violators).toEqual([]);
  });

  it('restricts expo-secure-store to lib/host-book.ts and lib/tailcat-transport.ts (never in state/app/components)', () => {
    const owners = new Set(['lib/host-book.ts', 'lib/tailcat-transport.ts']);
    const violators = sourceFiles
      .filter((f) => /['"]expo-secure-store['"]/.test(f.noComments) && !owners.has(f.rel))
      .map((f) => f.rel);
    expect(violators).toEqual([]);
  });

  it('forbids KeyboardAvoidingView in app/ screens (must use KeyboardInset)', () => {
    const violators = sourceFiles
      .filter((f) => f.rel.startsWith('app/') && /\bKeyboardAvoidingView\b/.test(f.noComments))
      .map((f) => f.rel);
    expect(violators).toEqual([]);
  });

  it('forbids Promise.withResolvers (unsupported in Hermes)', () => {
    const violators = sourceFiles
      .filter((f) => /Promise\.withResolvers/.test(f.noComments))
      .map((f) => f.rel);
    expect(violators).toEqual([]);
  });

  it('keeps /api/v3 endpoint calls inside lib/host-client-v3.ts, lib/pairing-v3.ts, lib/p2p-tunnel.ts, and contracts/host-v3.ts', () => {
    const owners = new Set(['lib/host-client-v3.ts', 'lib/pairing-v3.ts', 'lib/p2p-tunnel.ts', 'contracts/host-v3.ts']);
    const violators = sourceFiles
      .filter((f) => /\/api\/v3\b/.test(f.noComments) && !owners.has(f.rel))
      .map((f) => f.rel);
    expect(violators).toEqual([]);
  });

  it('uses V3_BEARER_SUBPROTOCOL (solco.bearer) for WebSocket auth', () => {
    const contracts = sourceFiles.find((f) => f.rel === 'contracts/host-v3.ts');
    const client = sourceFiles.find((f) => f.rel === 'lib/host-client-v3.ts');
    expect(contracts?.noComments).toContain("'solco.bearer'");
    expect(client?.noComments).toContain('V3_BEARER_SUBPROTOCOL');
  });

  it('forbids features/ from importing upward from @/app/', () => {
    const violators = sourceFiles
      .filter((f) => f.rel.startsWith('features/') && /['"]@\/app\//.test(f.noComments))
      .map((f) => f.rel);
    expect(violators).toEqual([]);
  });

  it('keeps src/contracts/ free of explicit any and raw JSON.parse', () => {
    const anyViolators = sourceFiles
      .filter((f) => f.rel.startsWith('contracts/') && /(:\s*any\b|\bas\s+any\b)/.test(f.noComments))
      .map((f) => f.rel);
    const jsonViolators = sourceFiles
      .filter((f) => f.rel.startsWith('contracts/') && /\bJSON\.parse\b/.test(f.noComments))
      .map((f) => f.rel);
    expect(anyViolators).toEqual([]);
    expect(jsonViolators).toEqual([]);
  });
});
