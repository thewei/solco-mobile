const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/**', '.expo/**', 'src/generated/**'],
  },
  // Global fragile-pattern & ownership guards
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-restricted-properties': [
        'error',
        {
          object: 'Promise',
          property: 'withResolvers',
          message: 'Hermes does not support Promise.withResolvers; use new Promise(...) instead.',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@react-navigation/*'],
              message: 'Expo Router owns navigation; do not import @react-navigation/* directly.',
            },
            {
              group: ['lucide-react', 'lucide-react-native'],
              message: 'Use @/components/icon and @/theme/glyphs instead of lucide.',
            },
          ],
        },
      ],
    },
  },
  // Ban Web-only DOM/Storage globals in native mobile code
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.web.{ts,tsx}', 'src/**/*.test.{ts,tsx}', 'src/app/+html.tsx'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'Web-only global window is forbidden in native mobile modules; use *.web.ts(x) or RN APIs.' },
        { name: 'document', message: 'Web-only global document is forbidden in native mobile modules; use *.web.ts(x).' },
        { name: 'localStorage', message: 'localStorage is forbidden in native mobile modules; use *.web.ts(x) storage twins.' },
        { name: 'sessionStorage', message: 'sessionStorage is forbidden in native mobile modules; use *.web.ts(x).' },
      ],
    },
  },
  // Screen layer (src/app) boundaries
  {
    files: ['src/app/**/*.{ts,tsx}'],
    ignores: ['src/app/**/*.web.{ts,tsx}'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'Web-only global window is forbidden in screens.' },
        { name: 'document', message: 'Web-only global document is forbidden in screens.' },
        { name: 'localStorage', message: 'localStorage is forbidden in screens.' },
        { name: 'sessionStorage', message: 'sessionStorage is forbidden in screens.' },
        { name: 'fetch', message: 'Screens must not call fetch directly; consume Host queries/services.' },
        { name: 'WebSocket', message: 'Screens must not open WebSockets directly; consume Host queries/services.' },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'react-native',
              importNames: ['KeyboardAvoidingView'],
              message: 'Use KeyboardInset (@/components/keyboard-inset) instead of KeyboardAvoidingView in screens.',
            },
            { name: 'expo-secure-store', message: 'Screens must not access SecureStore directly.' },
            { name: 'react-native-webrtc', message: 'Only src/lib/rd-native.ts and p2p-native.ts may import react-native-webrtc.' },
            { name: '@tabler/icons-react-native', allowTypeImports: true, message: 'Use @/components/icon instead of importing Tabler directly.' },
            { name: '@/lib/host-client-v3', importNames: ['createHostClientV3'], message: 'Screens must consume Host queries/hooks, not instantiate host-client-v3 directly.' },
            { name: '@/lib/host-connection-v3', message: 'Screens must not touch raw device credentials.' },
          ],
          patterns: [
            { group: ['@react-navigation/*'], message: 'Expo Router owns navigation.' },
            { group: ['lucide-react', 'lucide-react-native'], message: 'Use @/components/icon instead of lucide.' },
            { group: ['*solco-pinned-transport*', '*solco-foreground-service*'], message: 'Screens must not bind native modules directly.' },
          ],
        },
      ],
    },
  },
  // Component layer (src/components) boundaries
  {
    files: ['src/components/**/*.{ts,tsx}'],
    ignores: ['src/components/**/*.web.{ts,tsx}', 'src/components/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'Web-only global window is forbidden in native components.' },
        { name: 'document', message: 'Web-only global document is forbidden in native components.' },
        { name: 'localStorage', message: 'localStorage is forbidden in native components.' },
        { name: 'sessionStorage', message: 'sessionStorage is forbidden in native components.' },
        { name: 'fetch', message: 'Components must not call fetch directly.' },
        { name: 'WebSocket', message: 'Components must not open WebSockets directly.' },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'expo-secure-store', message: 'Components must not access SecureStore directly.' },
            { name: 'react-native-webrtc', message: 'Only src/lib/rd-native.ts and p2p-native.ts may import react-native-webrtc.' },
            { name: '@tabler/icons-react-native', allowTypeImports: true, message: 'Use @/components/icon instead of importing Tabler directly.' },
            { name: '@/lib/host-connection-v3', message: 'Components must not touch raw device credentials.' },
          ],
          patterns: [
            { group: ['@react-navigation/*'], message: 'Expo Router owns navigation.' },
            { group: ['lucide-react', 'lucide-react-native'], message: 'Use @/components/icon instead of lucide.' },
            { group: ['*solco-pinned-transport*', '*solco-foreground-service*'], message: 'Components must not bind native modules directly.' },
          ],
        },
      ],
    },
  },
  // State layer (src/state) boundaries: client-local only, no credentials, no upward imports
  {
    files: ['src/state/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'expo-secure-store', message: 'Tokens/credentials never enter Zustand state.' },
            { name: '@/lib/host-connection-v3', message: 'Credentials belong in SecureStore, not Zustand state.' },
            { name: '@/lib/host-client-v3', message: 'State stores must not call the Host client.' },
          ],
          patterns: [
            { group: ['@/app/*', '@/components/*', '@/features/*'], message: 'State layer must not import upward from features/components/app.' },
          ],
        },
      ],
    },
  },
  // Feature layer (src/features) boundaries: never import upward from app screens
  {
    files: ['src/features/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@/app/*'], message: 'Features must not import upward from app screens.' },
          ],
        },
      ],
    },
  },
  // Contracts & Theme layers: bottom of dependency DAG, strict typing & pure schemas
  {
    files: ['src/contracts/**/*.{ts,tsx}', 'src/theme/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-properties': [
        'error',
        {
          object: 'JSON',
          property: 'parse',
          message: 'Keep src/contracts/ pure schemas; parse untrusted JSON inside try/catch in lib/ or features/.',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@/app/*', '@/components/*', '@/features/*', '@/state/*'], message: 'Contracts and theme must not depend on state/features/components/app.' },
          ],
        },
      ],
    },
  },
]);
