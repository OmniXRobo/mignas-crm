#!/usr/bin/env bash
# Installs the app on the CI emulator, opens it against the live portal and saves screenshots of
# the intro, the first portal page, the offline screen and the notification channels, plus any
# crash in the log. Used by .github/workflows/portal-app.yml; output goes to ./shots.
set -u
APK="${1:?test APK path}"
PKG=com.omnixglobalai.portal
OUT=shots
mkdir -p "$OUT"

shot() { adb exec-out screencap -p > "$OUT/$1.png"; }

adb logcat -c
adb install -r "$APK"
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS || true
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 > /dev/null
sleep 1; shot 01-intro
sleep 2; shot 02-intro-late
sleep 9; shot 03-portal
sleep 6; shot 04-portal-settled

# Offline: the branded screen that reconnects by itself.
adb shell am force-stop "$PKG"
adb shell svc wifi disable; adb shell svc data disable
sleep 3
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 > /dev/null
sleep 12; shot 05-offline
adb shell svc wifi enable; adb shell svc data enable
sleep 15; shot 06-back-online

adb shell dumpsys notification | grep -A3 "$PKG" | grep -i "channel\|importance" | head -40 > "$OUT/channels.txt" || true
adb shell dumpsys jobscheduler | grep -i "$PKG" | head -20 > "$OUT/jobs.txt" || true
adb logcat -d -v time > "$OUT/logcat-full.txt"
grep -E "FATAL|AndroidRuntime|$PKG|chromium|Capacitor" "$OUT/logcat-full.txt" | tail -400 > "$OUT/logcat.txt" || true
if grep -q "FATAL EXCEPTION" "$OUT/logcat-full.txt"; then
  echo "The app crashed: see logcat.txt"
  exit 1
fi
