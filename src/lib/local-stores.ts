// [INPUT]: platform-split `local-store(.web).ts` primitives plus pure codecs in `src/lib/` and `src/features/feedback/`.
// [OUTPUT]: typed load/save/forget helpers for all 8 non-secret local preferences and caches, keeping exact file names and localStorage keys.
// [POS]: single shared registry replacing 16 boilerplate `*-storage(.web).ts` files.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { parseFeedbackCache, serializeFeedbackCache, type FeedbackCache } from '@/features/feedback/cache';
import { parseQueue, serializeQueue, type QueuedAnswer } from '@/features/feedback/outbox';
import { DEFAULT_APPEARANCE, parseAppearance, serializeAppearance, type Appearance } from '@/lib/appearance';
import { DEFAULT_CHAT_PREFS, parseChatPrefs, serializeChatPrefs, type ChatPrefs } from '@/lib/chat-prefs';
import { NO_LAUNCH_PICK, parseLaunchPick, serializeLaunchPick, type LaunchPick } from '@/lib/launch-pick';
import { readLocalText, removeLocalText, writeLocalText } from '@/lib/local-store';
import { parseCapsCache, serializeCapsCache, type CapsCache } from '@/lib/capabilities-cache';
import { parseResultsSeen, serializeResultsSeen, type ResultsSeen } from '@/lib/results-seen';
import { parsePrefs, serializePrefs, type TerminalPrefs } from '@/lib/terminal-prefs';

function createLocalStore<T>(opts: {
  file: string;
  key: string;
  fallback: () => T;
  parse: (raw: string | null) => T;
  serialize: (value: T) => string;
}) {
  return {
    async load(): Promise<T> {
      try {
        const raw = await readLocalText(opts.file, opts.key);
        return raw === null ? opts.fallback() : opts.parse(raw);
      } catch {
        return opts.fallback();
      }
    },
    async save(value: T): Promise<void> {
      await writeLocalText(opts.file, opts.key, opts.serialize(value));
    },
  };
}

const appearanceStore = createLocalStore<Appearance>({
  file: 'appearance.json',
  key: 'solco.appearance',
  fallback: () => DEFAULT_APPEARANCE,
  parse: parseAppearance,
  serialize: serializeAppearance,
});
export const loadAppearance = appearanceStore.load;
export const saveAppearance = appearanceStore.save;

const chatPrefsStore = createLocalStore<ChatPrefs>({
  file: 'chat-prefs.json',
  key: 'solco.chat-prefs',
  fallback: () => DEFAULT_CHAT_PREFS,
  parse: parseChatPrefs,
  serialize: serializeChatPrefs,
});
export const loadChatPrefs = chatPrefsStore.load;
export const saveChatPrefs = chatPrefsStore.save;

const launchPickStore = createLocalStore<LaunchPick>({
  file: 'launch-pick.json',
  key: 'solco.launchPick',
  fallback: () => NO_LAUNCH_PICK,
  parse: parseLaunchPick,
  serialize: serializeLaunchPick,
});
export const loadLaunchPick = launchPickStore.load;
export const saveLaunchPick = launchPickStore.save;

const capsCacheStore = createLocalStore<CapsCache>({
  file: 'capabilities-cache.json',
  key: 'solco.capsCache',
  fallback: () => ({}),
  parse: parseCapsCache,
  serialize: serializeCapsCache,
});
export const loadCapsCache = capsCacheStore.load;
export const saveCapsCache = capsCacheStore.save;

const resultsSeenStore = createLocalStore<ResultsSeen>({
  file: 'results-seen.json',
  key: 'solco.resultsSeen',
  fallback: () => ({}),
  parse: parseResultsSeen,
  serialize: serializeResultsSeen,
});
export const loadResultsSeen = resultsSeenStore.load;
export const saveResultsSeen = resultsSeenStore.save;

const safeHostSlug = (hostId: string) => hostId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);

const feedbackCacheFile = (hostId: string) => `feedback-cache-${safeHostSlug(hostId)}.json`;
const feedbackCacheKey = (hostId: string) => `solco.feedbackCache.${hostId.slice(0, 64)}`;

export async function loadFeedbackCache(hostId: string): Promise<FeedbackCache | null> {
  try {
    const raw = await readLocalText(feedbackCacheFile(hostId), feedbackCacheKey(hostId));
    return raw === null ? null : parseFeedbackCache(raw);
  } catch {
    return null;
  }
}

export async function saveFeedbackCache(hostId: string, cache: FeedbackCache): Promise<void> {
  await writeLocalText(feedbackCacheFile(hostId), feedbackCacheKey(hostId), serializeFeedbackCache(cache));
}

export async function forgetFeedbackCache(hostId: string): Promise<void> {
  await removeLocalText(feedbackCacheFile(hostId), feedbackCacheKey(hostId));
}

const feedbackOutboxFile = (hostId: string) => `feedback-outbox-${safeHostSlug(hostId)}.json`;
const feedbackOutboxKey = (hostId: string) => `solco.feedbackOutbox.${hostId.slice(0, 64)}`;

export async function loadFeedbackOutbox(hostId: string): Promise<QueuedAnswer[]> {
  try {
    const raw = await readLocalText(feedbackOutboxFile(hostId), feedbackOutboxKey(hostId));
    return raw === null ? [] : parseQueue(raw);
  } catch {
    return [];
  }
}

export async function forgetFeedbackOutbox(hostId: string): Promise<void> {
  await removeLocalText(feedbackOutboxFile(hostId), feedbackOutboxKey(hostId));
}

export async function saveFeedbackOutbox(hostId: string, items: QueuedAnswer[]): Promise<void> {
  if (items.length === 0) return forgetFeedbackOutbox(hostId);
  await writeLocalText(feedbackOutboxFile(hostId), feedbackOutboxKey(hostId), serializeQueue(items));
}

export async function loadLastAssistant(): Promise<string> {
  const raw = await readLocalText('last-assistant.txt', 'solco.lastAssistant');
  return (raw ?? '').trim().slice(0, 64);
}

export async function saveLastAssistant(id: string): Promise<void> {
  await writeLocalText('last-assistant.txt', 'solco.lastAssistant', id.slice(0, 64));
}

const terminalBlobFile = (name: string) => `terminal-${name}.json`;
const terminalBlobKey = (name: string) => `solco.terminal${name.charAt(0).toUpperCase()}${name.slice(1)}`;

export async function readBlob(name: string): Promise<string | null> {
  return readLocalText(terminalBlobFile(name), terminalBlobKey(name));
}

export async function writeBlob(name: string, text: string): Promise<void> {
  await writeLocalText(terminalBlobFile(name), terminalBlobKey(name), text);
}

export async function loadPrefs(): Promise<TerminalPrefs> {
  return parsePrefs(await readBlob('prefs'));
}

export async function savePrefs(prefs: TerminalPrefs): Promise<void> {
  await writeBlob('prefs', serializePrefs(prefs));
}
