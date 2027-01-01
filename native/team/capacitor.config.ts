import type { CapacitorConfig } from '@capacitor/cli'

/**
 * OnFly Dispatch, the team's iPhone app (Apple account: SkyIQ). The client
 * portal's shell is the separate project at the root of this repo.
 *
 * The app id is permanent once the first build is uploaded to Apple.
 */
const config: CapacitorConfig = {
  appId: 'com.skyiq.onflydispatch',
  appName: 'OnFly Dispatch',
  webDir: 'www',
  ios: {
    contentInset: 'never',
    backgroundColor: '#0C0C0E',
    preferredContentMode: 'mobile',
  },
  plugins: {
    SplashScreen: { launchAutoHide: true, backgroundColor: '#0C0C0E', showSpinner: false },
    StatusBar: { style: 'DARK' },
    PushNotifications: { presentationOptions: ['banner', 'sound', 'badge'] },
  },
}

export default config
