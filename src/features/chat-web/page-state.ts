// Transitional re-export during M1–M3 migration; canonical module is `@/features/chat/chat-view-model`.
export {
  DEFAULT_CHAT_FEATURES as PHONE_FEATURES,
  dispositionOf,
  echoConfirmed,
  EMPTY_CHAT_CATALOG as EMPTY_CATALOG,
  toChatViewCatalog as toPageCatalog,
  toChatViewModel as toPageState,
  type ChatViewCatalog as PageCatalog,
  type ChatViewDisposition as PageDisposition,
  type ChatViewFeatures as PageFeatures,
  type ChatViewInput as PageInput,
  type ChatViewInteraction as PageInteraction,
  type ChatViewModel as PageState,
} from '@/features/chat/chat-view-model';
