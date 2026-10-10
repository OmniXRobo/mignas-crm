#!/usr/bin/env bash
# Installs the app on the CI emulator, opens it against the live portal and saves screenshots of
# the intro, the first portal page, the offline screen and the notification channels, plus any
# crash in the log. Used by .github/workflows/portal-app.yml; output goes to ./shots.
set -u
# Every adb step gets a time limit, so a stuck emulator never holds the job.
APK="${1:?test APK path}"
PKG=com.omnixglobalai.portal
OUT=shots
mkdir -p "$OUT"

shot() { timeout 30 adb exec-out screencap -p > "$OUT/$1.png"; }

adb logcat -c
adb install -r "$APK"
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS || true
# The CI emulator draws in software, so everything is several times slower than on a phone.
adb shell am start -n "$PKG/.MainActivity" > /dev/null
sleep 2; shot 01-launch
sleep 3; shot 02-intro
sleep 25; shot 03-portal
sleep 30; shot 04-portal-settled

# Offline: the branded screen that reconnects by itself.
adb shell am force-stop "$PKG"
adb shell svc wifi disable; adb shell svc data disable
sleep 3
adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null
adb shell am start -n "$PKG/.MainActivity" > /dev/null
sleep 20; shot 05-offline
adb shell svc wifi enable; adb shell svc data enable
sleep 40; shot 06-back-online

timeout 60 adb shell dumpsys notification | grep -A3 "$PKG" | grep -i "channel\|importance" | head -40 > "$OUT/channels.txt" || true
timeout 60 adb shell dumpsys jobscheduler | grep -i "$PKG" | head -20 > "$OUT/jobs.txt" || true
timeout 60 adb logcat -d -v time > "$OUT/logcat-full.txt"
grep -E "FATAL|AndroidRuntime|$PKG|chromium|Capacitor" "$OUT/logcat-full.txt" | tail -400 > "$OUT/logcat.txt" || true
if grep -q "FATAL EXCEPTION" "$OUT/logcat-full.txt"; then
  echo "The app crashed: see logcat.txt"
  exit 1
fi
