# Demo Travel CRM phone app

Android APK and iPhone app for https://crm.demotravel.example, built with Capacitor 8. The app opens
the live CRM inside a native shell, so every server update shows up in the app with no new
install. Private distribution only: no Play Store or App Store submission.

## What the shell adds

- Demo Travel logo as the home-screen icon (adaptive on Android) and splash screen, light and dark.
- Fastest screen refresh the phone has (90/120 Hz) on Android.
- Light system haptic on every tap and a firmer one on long-press (follows the phone's
  touch-feedback setting).
- Status bar takes the colour of the top of the page (green header, chat wallpaper, dark mode).
- Back button like WhatsApp: closes open menus and dialogs first, then goes back, and at the start
  sends the app to the background instead of closing it.
- Stays signed in: cookies are written to disk on every pause and excluded from backups and
  phone-to-phone transfer, so a new phone must sign in itself. (Sliding 30-day sessions come from
  the API patch `sliding-sessions.patch`.)
- File downloads (CVs, chat documents) go to the phone's Downloads with a notification.
- Microphone and camera for voice notes, calls and photos, asked the first time they are used.
- Branded "Can't reach Demo Travel CRM" screen with automatic retry when the phone is offline.
- New-chat notifications with sound while the app is closed (Android, ADR 0029 in the CRM): a
  "New chats" channel that pops up, rings and vibrates, a plane status-bar icon, one notification
  per chat that updates with the newest message, and a tap opens that chat. Needs
  `android/app/google-services.json` from the Firebase project at build time; without it the app
  builds and runs with notifications off.

The phone behaviour lives in `www/flydesk-app.js`, shared by Android (`MainActivity.java`) and
iOS (`FlyDeskViewController.swift`).

## Build the Android APK

Needs Node 22, JDK 21 and the Android SDK (platform 36, build-tools 36).

```sh
npm ci
echo "sdk.dir=$ANDROID_HOME" > android/local.properties
# android/keystore.properties and the .jks it names: the company's own key (../guides/phone-app.md)
npm run apk
# → android/app/build/outputs/apk/release/app-release.apk
```

Raise `versionCode` and `versionName` in `android/app/build.gradle` for each new APK so phones
install it as an update. Always sign with the same key, or phones refuse the update.

## Firebase (notifications)

1. The company's own Firebase project → Android app with the `mobileAppId` from `../brand.json` →
   download `google-services.json` into `android/app/` (kept out of git) and rebuild the APK.
2. Project settings → Service accounts → Generate new private key → the server's
   `FCM_SERVICE_ACCOUNT` (worker), see the CRM's `.env.example`.

iPhone notifications: not wired yet. iOS gives the app an APNs token; it needs the Firebase iOS
SDK (FirebaseMessaging via Swift Package Manager), `GoogleService-Info.plist`, the Push
Notifications capability and an APNs key uploaded to Firebase, all of which need the Apple
Developer account.

## Build for iPhone

Needs a Mac with Xcode 16+. `npm ci && npx cap sync ios && npx cap open ios`, pick your Apple
team under Signing & Capabilities, then Product → Archive and export as Ad Hoc. See
`INSTALL.md` for the options.

## Icons and splash

`npm run assets` rebuilds every icon and splash size from `www/logo.png` (a copy of
`../crm/brand/logo-transparent.png`; `rebrand.mjs` copies it). The logo is never recoloured.
