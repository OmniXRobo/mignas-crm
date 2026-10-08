# Installing the Demo Travel CRM app

## Android (any phone, Android 7 or newer)

1. Send the APK you built (`android/app/build/outputs/apk/release/app-release.apk`) to the phone (WhatsApp it to yourself, Google Drive, or a download link).
2. Tap the file. Android asks to allow installs from that app (Files, Chrome or WhatsApp): allow it.
3. Tap Install, then Open. Sign in once with email, password and the Google Authenticator code.
   After that the phone stays signed in.

Updates: install the newer APK over the old one; staff stay signed in.
Google Play Protect may say the app is "unrecognised" because it is not from the Play Store. Tap
"More details" → "Install anyway".

## iPhone

Apple only allows apps outside the App Store in these ways:

1. **Home-screen app (works today, free).** Open https://crm.demotravel.example in Safari → Share →
   Add to Home Screen. It opens full-screen with the company icon and stays signed in.
2. **Ad Hoc install of the real app (no App Store review).** Needs an Apple Developer account
   (USD 99 a year) and a Mac. Each iPhone's ID (UDID) is registered once (up to 100 per year);
   the build is then installed from a link or Apple Configurator. The Xcode project is ready in
   `app/ios/` of the flydesk-mobile folder.
3. **Personal install with a free Apple ID.** Works from a Mac with Xcode, but the app stops
   opening after 7 days and must be reinstalled, so it is only good for testing.
