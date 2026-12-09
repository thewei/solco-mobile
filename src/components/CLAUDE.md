# components/
Rules:
- Components are presentation owners. Host queries, provider/session files, Herdr focus, and runtime lifecycle stay in feature controllers/services.
- Screens draw icons only through `components/icon` (`theme/glyphs`), never importing `@tabler/icons-react-native` or `lucide` directly.
- Keyboard avoidance uses `KeyboardInset` (`keyboard-inset.tsx`), never `KeyboardAvoidingView`.
