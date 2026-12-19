import { existsSync } from 'node:fs';
import type { ExpoConfig } from 'expo/config';

// Real Android system push is opt-in and requires the owner's EAS Project ID
// plus FCM v1 credentials. No Firebase service-account secret belongs in the
// app bundle or repo. A local google-services.json is used by native builds.
const fcmConfig = process.env.SOLCO_GOOGLE_SERVICES_FILE;
const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;

// Side-by-side experiment builds: SOLCO_APP_ID_SUFFIX=.ghostty installs as its own app (own id, own name, own data)
// next to the real Solco instead of replacing it. Unset = the normal app.
const idSuffix = process.env.SOLCO_APP_ID_SUFFIX ?? '';

const config: ExpoConfig = {
  name: idSuffix ? `Solco ${idSuffix.replace(/^\./, '')}` : 'Solco',
  slug: 'solco-mobile',
  // `solco` carries the Mac's pairing link (solco://pair?…).
  scheme: 'solco',
  version: '0.14.0',
  ...(projectId ? { extra: { eas: { projectId } } } : {}),
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  ios: {
    bundleIdentifier: `com.whstudio.solco.mobile${idSuffix}`,
    supportsTablet: true,
    infoPlist: {
      NSMicrophoneUsageDescription: 'Dictate a message to your coding agent; the Mac turns it into text.',
      // iOS asks before an app talks to a device on the local network; without this text the Mac on the same Wi-Fi is silently unreachable.
      NSLocalNetworkUsageDescription: 'Connect to Solco on your Mac over the local network.',
      // Bonjour discovery for zero-config LAN Mac host lookup via Network.framework NWBrowser.
      NSBonjourServices: ['_solco._tcp'],
    },
  },
  android: {
    package: `com.whstudio.solco.mobile${idSuffix}`,
    ...(fcmConfig && existsSync(fcmConfig) ? { googleServicesFile: fcmConfig } : {}),
    edgeToEdgeEnabled: true,
    // Dictation records in the Chat WebView and the Mac transcribes it (capabilities.voice), so the app
    // asks for the microphone itself; expo-camera's own request stays off (recordAudioAndroid: false below).
    permissions: ['android.permission.RECORD_AUDIO'],
    predictiveBackGestureEnabled: true,
    // Cleartext note: the Host API is plain http://<lan-ip>:8756, but SDK 54's
    // ExpoConfig has no usesCleartextTraffic field. The flag lives directly in
    // android/app/src/main/AndroidManifest.xml (android:usesCleartextTraffic="true").
    // If android/ is ever regenerated with --clean, re-add it to the manifest.
    icon: './assets/icon.png',
    adaptiveIcon: {
      foregroundImage: './assets/android-adaptive-fg.png',
      backgroundImage: './assets/icon.png',
    },
  },
  plugins: [
    // Expo SDK 54 lacks UIScene bootstrap required by Xcode 27 / iOS 27, so this is opt-in (SOLCO_IOS_SCENES=1):
    // it moves window creation into the scene delegate, which crashes expo-dev-client at launch ("Cannot find the
    // keyWindow") and is not needed on Xcode <= 26. Remove once migrated to SDK 58's official scene lifecycle.
    ...(process.env.SOLCO_IOS_SCENES === '1' ? ['./plugins/with-ios27-scene-lifecycle'] : []),
    // expo-libghostty (terminal renderer experiment) never sets ndkVersion; see the plugin header.
    './plugins/with-libghostty-ndk',
    // expo-libghostty's iOS pod needs iOS 16.4 (SDK 54 default 15.1 silently drops the pod); see the plugin header.
    './plugins/with-libghostty-ios-target',
    // Free Personal Team cannot sign `aps-environment`; iOS has no push path yet (Android-only), so drop it.
    './plugins/with-ios-no-push-entitlement',
    'expo-router',
    'expo-secure-store',
    // Local alerts always work with an active app process. Expo OS push is
    // optional on FCM-enabled Android builds; on China vivo ROMs without
    // Google Play Services it falls back to keep-alive/local notifications.
    'expo-notifications',
    // "Share to Solco": Android text/links only (iOS would need a share extension target; not offered).
    ['expo-share-intent', { disableIOS: true, androidIntentFilters: ['text/*'] }],
    // Home-screen widget (Android): the count bar + the three most urgent agents. `not_keyguard` keeps agent
    // titles off the lock screen; the system's own tick is the 30-minute minimum, the app pushes live updates.
    [
      'react-native-android-widget',
      {
        widgets: [
          {
            name: 'SolcoAgents',
            label: 'Solco Agents',
            description: 'Who needs you, who is working, and a tap into the most urgent agent.',
            minWidth: '250dp',
            minHeight: '110dp',
            targetCellWidth: 4,
            targetCellHeight: 2,
            resizeMode: 'horizontal|vertical',
            widgetCategory: 'not_keyguard',
            updatePeriodMillis: 1_800_000,
          },
        ],
      },
    ],
    ['expo-camera', { cameraPermission: 'Scan the pairing QR code shown on your Mac.', microphonePermission: false, recordAudioAndroid: false }],
    [
      'expo-splash-screen',
      {
        backgroundColor: '#090909',
        image: './assets/splash-icon.png',
        imageWidth: 200,
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
    reactCompiler: true,
  },
};

export default config;
