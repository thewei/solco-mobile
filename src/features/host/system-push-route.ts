// The OS can launch Solco from a push while no React listener was mounted.
// Only a validated Assistant Activity route from the known push shape may
// navigate on cold start. Never execute notification actions during replay.
export function assistantPushRoute(data: Record<string, unknown> | null | undefined):
  { pathname: '/assistants/activity/[id]'; params: { id: string } } | null {
  const raw = data?.route;
  if (typeof raw !== 'string' || raw.length > 600) return null;
  try {
    const route: unknown = JSON.parse(raw);
    if (typeof route !== 'object' || route === null) return null;
    const candidate = route as Record<string, unknown>;
    if (candidate.pathname !== '/assistants/activity/[id]') return null;
    const params = candidate.params;
    if (typeof params !== 'object' || !params) return null;
    const id = (params as Record<string, unknown>).id;
    if (typeof id !== 'string' || !/^[a-z]_[A-Za-z0-9]{1,40}$/.test(id)) return null;
    return { pathname: '/assistants/activity/[id]', params: { id } };
  } catch {
    return null;
  }
}

// Public bootstrap hostId (first 16 hex digits of the Mac's pinned TLS
// fingerprint). An untrusted notification must never select an unknown Mac.
export function assistantPushHostId(data: Record<string, unknown> | null | undefined): string | null {
  const value = data?.hostId;
  return typeof value === 'string' && /^[0-9a-f]{16}$/i.test(value) ? value.toLowerCase() : null;
}

const ALLOWED_COLD_START_PATHNAMES = new Set([
  '/chat/[paneId]',
  '/terminal/[terminalId]',
  '/feedback',
  '/vault',
  '/automations/[name]',
  '/assistants/[id]',
  '/assistants/group/[id]',
]);

export type ValidatedNotificationRoute =
  | { pathname: '/assistants/activity/[id]'; params: { id: string } }
  | { pathname: string; params?: Record<string, string> };

/** Validates a notification's `data.route` for cold-start replay across known in-app destinations. */
export function notificationColdStartRoute(
  data: Record<string, unknown> | null | undefined,
): ValidatedNotificationRoute | null {
  const activity = assistantPushRoute(data);
  if (activity) return activity;
  const raw = data?.route;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1000) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'string') {
      return ALLOWED_COLD_START_PATHNAMES.has(parsed) ? { pathname: parsed } : null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const candidate = parsed as Record<string, unknown>;
    if (typeof candidate.pathname !== 'string' || !ALLOWED_COLD_START_PATHNAMES.has(candidate.pathname)) return null;
    if (candidate.params === undefined) return { pathname: candidate.pathname };
    if (typeof candidate.params !== 'object' || candidate.params === null || Array.isArray(candidate.params)) return null;
    const cleanParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(candidate.params as Record<string, unknown>)) {
      if (typeof v !== 'string' || v.includes('..') || v.length > 300) return null;
      cleanParams[k] = v;
    }
    return { pathname: candidate.pathname, params: cleanParams };
  } catch {
    return null;
  }
}
