// [INPUT]: the raw text a storage twin read back (anything, including nothing or garbage), and a live capabilities answer.
// [OUTPUT]: `CapsCache` (host + instance key → that Mac's `capabilities`), `parseCapsCache`, `serializeCapsCache`, `rememberCaps`.
// [POS]: pure codec between `features/host/known-capabilities` and `local-stores` (native file / web localStorage). The last answer a
//        Mac gave about what it serves — feature flags only, no tokens, no addresses — kept so Settings can draw its rows at launch
//        instead of popping them in when the first bootstrap lands. Never authoritative: the live answer replaces it as soon as it exists.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: unreadable input is an empty cache (never throws); an entry that no longer matches the capabilities schema is dropped;
//             at most MAX_ENTRIES keys are kept, the most recently remembered last.
import { bootstrapV3Schema, type BootstrapV3 } from '@/contracts/host-v3';

export type Capabilities = BootstrapV3['capabilities'];
export type CapsCache = Record<string, Capabilities>;

const MAX_ENTRIES = 16;
const capabilitiesSchema = bootstrapV3Schema.shape.capabilities;

export function parseCapsCache(raw: string | null): CapsCache {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const out: CapsCache = {};
    for (const [key, entry] of Object.entries(value)) {
      const parsed = capabilitiesSchema.safeParse(entry);
      if (key && parsed.success) out[key] = parsed.data;
    }
    return out;
  } catch {
    return {};
  }
}

export function serializeCapsCache(cache: CapsCache): string {
  return JSON.stringify(cache);
}

/** The cache with `caps` remembered under `key`, or null when it already holds exactly that. */
export function rememberCaps(cache: CapsCache, key: string, caps: Capabilities): CapsCache | null {
  if (!key) return null;
  if (cache[key] && JSON.stringify(cache[key]) === JSON.stringify(caps)) return null;
  const { [key]: _old, ...rest } = cache;
  const kept = Object.entries(rest).slice(-(MAX_ENTRIES - 1));
  return { ...Object.fromEntries(kept), [key]: caps };
}
