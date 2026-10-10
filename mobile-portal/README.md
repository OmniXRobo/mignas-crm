# OmniX Global Ai client app

Android APK for the client portal at https://user.omnixglobalai.com, built with Capacitor 8. The app
opens the live portal inside a native shell, so every portal update shows up in the app with no new
install, and the live MT5 screen is the same one the website shows. Private distribution only (no
Play Store). The staff app for soft.omnixglobalai.com is a separate app in `../mobile`.

## What the shell adds

- Cinematic native intro (`IntroView.java`): the gold OmniX globe rises out of a night sky with a
  breathing halo, a light sweep and a neon loading line, while the portal loads behind it.
- Dark gold app icon (adaptive) and a dark launch screen, so there is never a white flash.
- Full-screen live MT5 view: the portal's **Full screen** button lays the live frame over the whole
  phone, hides the system bars, turns the phone sideways and keeps the screen on. The back button
  leaves full screen. (Android's web view can't do element full screen by itself; `www/portal-app.js`
  answers the portal's own Fullscreen API calls, so the portal needs no change.)
- Notifications without any server change (`PortalWatcher.java`), in two channels the client can
  mute separately:
  - **Live trades**: trades our EAs open and close on our live accounts (more than 3 at once
    become one summary).
  - **Orders and licences**: payment confirmed, being checked or refused; a new licence; a licence
    ending within 3 days, or ended.
  The open app looks every 20 seconds (orders and licences every minute). While the app is closed,
  Android runs a check about every 15 minutes (its shortest interval; `WatchWorker.java`). The first
  look after install or after another client signs in only remembers what is there.
- Fastest screen refresh the phone has (90/120 Hz), light haptic on taps, system bars that follow
  the page colour, back button like any app, stays signed in, file downloads, branded offline screen
  that reconnects by itself. English and Arabic.
- Only four permissions: internet, network state, notifications and vibration.

## Build

CI builds it: `.github/workflows/portal-app.yml` makes `app-release-unsigned.apk` (artifact
`omnix-portal-unsigned`, with `apksigner.jar`) and opens it on an emulator against the live portal
(artifact `omnix-portal-emulator-shots`).

Locally: Node 22, JDK 21 and the Android SDK (platform 36, build-tools 36).

```sh
npm ci
echo "sdk.dir=$ANDROID_HOME" > android/local.properties
npm run apk   # → android/app/build/outputs/apk/release/
```

With `android/keystore.properties` and the key it names present, the release APK comes out signed.

## Signing

The app has its own key (`omnix-client-app.jks`, kept with the company, never in git). Every
update must be signed with it, or phones refuse to install it over the old one. To sign the CI
build:

```sh
java -jar apksigner.jar sign --ks omnix-client-app.jks --ks-key-alias omnix-client \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true \
  --out OmniX-Global-Ai-<version>.apk app-release-unsigned.apk
java -jar apksigner.jar verify --verbose OmniX-Global-Ai-<version>.apk
```

Raise `versionCode` and `versionName` in `android/app/build.gradle` for each new APK.

## Offering it to clients

Clients download the app from the "App download for Android" card on the portal home page (hidden
inside the app and on iPhones). To publish a new signed version, copy it over
`crm/apps/web/public/downloads/android-app.apk` and update `version` and `sizeMb` in
`crm/apps/web/src/components/portal/portal-app-download.tsx`; it reaches clients with the next
server deploy.

## Icons

`npm run assets` rebuilds the icon, intro logo, notification picture and offline logo from
`assets/logo-source.png`.
