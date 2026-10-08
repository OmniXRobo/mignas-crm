# Phone app for a new company

The app in `mobile/` opens the company's live CRM (`https://crm.<domain>`) inside a native shell, with push notifications for new chats. Name, domain and app id come from `brand.json` through `rebrand.mjs`; icons come from the logo (`npm run assets`).

Each company gets **its own** signing key and **its own** Firebase project. Never reuse another company's.

## 1. Signing key (Android), once per company

Phones only install an update signed with the same key as the first install, so this key is made once and kept safe for the life of the app.

```sh
cd mobile/android
keytool -genkeypair -v -keystore company-release.jks -alias release \
  -keyalg RSA -keysize 4096 -validity 10000
```

Then create `mobile/android/keystore.properties` (kept out of git by `.gitignore`):

```properties
storeFile=company-release.jks
storePassword=<the password you chose>
keyAlias=release
keyPassword=<the password you chose>
```

Keep an offline copy of both files (for example a USB drive) with the company owner. Never put them in a chat or a public repository.

## 2. Firebase (notifications)

1. console.firebase.google.com → **Add project** (the CRM's name).
2. **Add app** → Android → package name = `mobileAppId` from `brand.json` → download `google-services.json` into `mobile/android/app/` (kept out of git).
3. Project settings → **Service accounts** → **Generate new private key**. This JSON goes on the server as the worker's `FCM_SERVICE_ACCOUNT` (see `crm/.env.example` and `crm/docs/integrations/firebase-fcm.md`). Never paste it into a chat.

Without `google-services.json` the app still builds and works, with notifications off.

## 3. Build the APK

Needs Node 22, JDK 21 and the Android SDK (platform 36, build-tools 36). Details in `mobile/README.md`.

```sh
cd mobile
npm ci
npm run assets          # icons and splash from www/logo.png
echo "sdk.dir=$ANDROID_HOME" > android/local.properties
npm run apk             # → android/app/build/outputs/apk/release/app-release.apk
```

Raise `versionCode` and `versionName` in `android/app/build.gradle` for each new APK.

## 4. Install on phones

See `mobile/INSTALL.md` (Android APK sideload; iPhone home-screen app or Ad Hoc build).
