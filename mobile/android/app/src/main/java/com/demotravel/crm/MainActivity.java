package com.demotravel.crm;

import android.app.DownloadManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.Display;
import android.view.HapticFeedbackConstants;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import com.google.firebase.FirebaseApp;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * Demo Travel CRM shell. The CRM itself is served by crm.demotravel.example; this activity adds what a
 * phone app needs on top: highest screen refresh rate, persistent sign-in cookies, file downloads,
 * system-bar colours that follow the page, new-chat notifications with sound, and the shared app
 * layer script (www/flydesk-app.js).
 */
public class MainActivity extends BridgeActivity {

    private String appLayer;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        useHighestRefreshRate();
        createChatChannel();

        WebView web = bridge.getWebView();
        WebSettings s = web.getSettings();
        s.setMediaPlaybackRequiresUserGesture(false); // voice notes and call audio play on tap-free events
        s.setTextZoom(100); // the CRM has its own text-size setting; ignore system font scaling twice
        web.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        web.setHapticFeedbackEnabled(true);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);

        web.addJavascriptInterface(new NativeBridge(), "FlyDeskNative");
        web.setDownloadListener((url, userAgent, contentDisposition, mimeType, length) ->
            download(url, userAgent, contentDisposition, mimeType)
        );

        appLayer = readAsset("public/flydesk-app.js");
        bridge.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageLoaded(WebView view) {
                    if (appLayer != null) view.evaluateJavascript(appLayer, null);
                }
            }
        );
    }

    @Override
    public void onPause() {
        super.onPause();
        // Write sign-in cookies to disk now, so a killed app stays signed in.
        CookieManager.getInstance().flush();
    }

    /** WhatsApp-style channel for new-chat notifications: pops up, plays the sound, vibrates. */
    private void createChatChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel("chats", getString(R.string.channel_chats), NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription(getString(R.string.channel_chats_description));
        ch.setSound(
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
            new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
        );
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[] { 0, 180, 120, 180 });
        ch.enableLights(true);
        ch.setLightColor(Color.parseColor("#00A884"));
        ch.setShowBadge(true);
        nm.createNotificationChannel(ch);
    }

    /** Firebase is set up only when the build carried google-services.json. */
    private boolean firebaseReady() {
        try {
            return !FirebaseApp.getApps(this).isEmpty() || FirebaseApp.initializeApp(this) != null;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** Ask for the panel's fastest mode (90/120 Hz) at the current resolution. */
    private void useHighestRefreshRate() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        Window window = getWindow();
        Display display = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ? getDisplay() : window.getWindowManager().getDefaultDisplay();
        if (display == null) return;
        Display.Mode now = display.getMode();
        Display.Mode best = now;
        for (Display.Mode m : display.getSupportedModes()) {
            if (
                m.getPhysicalWidth() == now.getPhysicalWidth() &&
                m.getPhysicalHeight() == now.getPhysicalHeight() &&
                m.getRefreshRate() > best.getRefreshRate()
            ) {
                best = m;
            }
        }
        WindowManager.LayoutParams lp = window.getAttributes();
        lp.preferredDisplayModeId = best.getModeId();
        lp.preferredRefreshRate = best.getRefreshRate();
        window.setAttributes(lp);
    }

    private void download(String url, String userAgent, String contentDisposition, String mimeType) {
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) {
            Toast.makeText(this, R.string.download_unsupported, Toast.LENGTH_SHORT).show();
            return;
        }
        String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
        String cookie = CookieManager.getInstance().getCookie(url);
        if (cookie != null) req.addRequestHeader("Cookie", cookie);
        req.addRequestHeader("User-Agent", userAgent);
        req.setMimeType(mimeType);
        req.setTitle(name);
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) return;
        dm.enqueue(req);
        Toast.makeText(this, getString(R.string.downloading, name), Toast.LENGTH_SHORT).show();
    }

    private String readAsset(String name) {
        try (InputStream in = getAssets().open(name); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        } catch (IOException e) {
            return null;
        }
    }

    /** Called from flydesk-app.js: system-bar colours, haptics, and whether push is set up. */
    private class NativeBridge {

        @JavascriptInterface
        public void setBars(String colour, boolean darkIcons) {
            final int c;
            try {
                c = Color.parseColor(colour);
            } catch (IllegalArgumentException e) {
                return;
            }
            runOnUiThread(() -> {
                Window w = getWindow();
                w.getDecorView().setBackgroundColor(c);
                if (Build.VERSION.SDK_INT < 35) {
                    w.setStatusBarColor(c);
                }
                WindowInsetsControllerCompat ctl = WindowCompat.getInsetsController(w, w.getDecorView());
                ctl.setAppearanceLightStatusBars(darkIcons);
                ctl.setAppearanceLightNavigationBars(darkIcons);
            });
        }

        @JavascriptInterface
        public boolean pushAvailable() {
            return firebaseReady();
        }

        @JavascriptInterface
        public void tick(boolean longPress) {
            int kind = longPress ? HapticFeedbackConstants.LONG_PRESS : HapticFeedbackConstants.KEYBOARD_TAP;
            runOnUiThread(() -> bridge.getWebView().performHapticFeedback(kind));
        }
    }
}
