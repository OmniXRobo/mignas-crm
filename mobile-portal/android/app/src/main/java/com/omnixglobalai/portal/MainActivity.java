package com.omnixglobalai.portal;

import android.Manifest;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.view.Display;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * OmniX Global Ai client app. The client portal itself is served by user.omnixglobalai.com, so the
 * app always matches the website; this activity adds what a phone app needs on top: a cinematic
 * intro, the fastest screen refresh the phone has, a true full-screen live MT5 view that turns
 * sideways, notifications for trades, payments and licences, persistent sign-in, downloads, and
 * the shared app layer script (www/portal-app.js).
 */
public class MainActivity extends BridgeActivity {

    /** Read by {@link WatchWorker}: the open app watches for itself. */
    static volatile boolean inForeground;

    private static final long LIVE_EVERY_MS = 20_000;
    private static final long ACCOUNT_EVERY_MS = 60_000;
    private static final int ASK_NOTIFICATIONS = 4701;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService watcher = Executors.newSingleThreadExecutor();
    private String appLayer;
    private IntroView intro;
    private String pendingPath;
    private boolean full;
    private long lastAccountCheck;

    private final Runnable watch = new Runnable() {
        @Override
        public void run() {
            long now = System.currentTimeMillis();
            boolean account = now - lastAccountCheck >= ACCOUNT_EVERY_MS;
            if (account) lastAccountCheck = now;
            Context app = getApplicationContext();
            watcher.execute(() -> PortalWatcher.check(app, false, account));
            main.postDelayed(this, LIVE_EVERY_MS);
        }
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        useHighestRefreshRate();
        Notifier.createChannels(this);
        defaultOrientation();

        WebView web = bridge.getWebView();
        web.setBackgroundColor(Color.parseColor("#05070F"));
        WebSettings s = web.getSettings();
        s.setTextZoom(100); // the portal sizes its own text; don't apply the system font scale twice
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        web.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        web.setHapticFeedbackEnabled(true);
        web.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);

        web.addJavascriptInterface(new NativeBridge(), "OmniXNative");
        web.setDownloadListener((url, userAgent, contentDisposition, mimeType, length) -> download(url, userAgent, contentDisposition, mimeType));

        appLayer = readAsset("public/portal-app.js");
        bridge.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageLoaded(WebView view) {
                    if (appLayer != null) view.evaluateJavascript(appLayer, null);
                    if (intro != null) intro.pageReady();
                    String path = pendingPath;
                    if (path != null) {
                        pendingPath = null;
                        view.loadUrl(Portal.ORIGIN + path);
                    }
                }
            }
        );

        Window w = getWindow();
        w.getDecorView().setBackgroundColor(Color.parseColor("#05070F"));
        WindowInsetsControllerCompat ctl = WindowCompat.getInsetsController(w, w.getDecorView());
        ctl.setAppearanceLightStatusBars(false);
        ctl.setAppearanceLightNavigationBars(false);

        if (savedInstanceState == null) {
            intro = new IntroView(this, () -> intro = null);
            ((ViewGroup) findViewById(android.R.id.content)).addView(intro, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            intro.play();
        }
        takePath(getIntent());
        WatchWorker.schedule(this);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String before = pendingPath;
        takePath(intent);
        if (pendingPath != null && !pendingPath.equals(before) && intro == null) {
            String path = pendingPath;
            pendingPath = null;
            bridge.getWebView().loadUrl(Portal.ORIGIN + path);
        }
    }

    /** A tapped notification names the portal page to open. */
    private void takePath(Intent intent) {
        String path = intent == null ? null : intent.getStringExtra(Notifier.EXTRA_PATH);
        if (path != null && Portal.isKnownPage(path)) pendingPath = path;
    }

    @Override
    public void onResume() {
        super.onResume();
        inForeground = true;
        main.removeCallbacks(watch);
        main.postDelayed(watch, 4000);
        if (full) immersive(true);
    }

    @Override
    public void onPause() {
        super.onPause();
        inForeground = false;
        main.removeCallbacks(watch);
        // Write sign-in cookies to disk now, so a killed app stays signed in.
        CookieManager.getInstance().flush();
    }

    @Override
    public void onDestroy() {
        main.removeCallbacksAndMessages(null);
        watcher.shutdownNow();
        super.onDestroy();
    }

    /** Phones stand upright; tablets turn freely. The live screen turns sideways in full screen. */
    private void defaultOrientation() {
        boolean tablet = getResources().getConfiguration().smallestScreenWidthDp >= 600;
        setRequestedOrientation(tablet ? ActivityInfo.SCREEN_ORIENTATION_FULL_USER : ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT);
    }

    private void immersive(boolean on) {
        Window w = getWindow();
        WindowInsetsControllerCompat ctl = WindowCompat.getInsetsController(w, w.getDecorView());
        if (on) {
            ctl.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            ctl.hide(WindowInsetsCompat.Type.systemBars());
            w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = w.getAttributes();
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                w.setAttributes(lp);
            }
        } else {
            ctl.show(WindowInsetsCompat.Type.systemBars());
            w.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = w.getAttributes();
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
                w.setAttributes(lp);
            }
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
            if (m.getPhysicalWidth() == now.getPhysicalWidth() && m.getPhysicalHeight() == now.getPhysicalHeight() && m.getRefreshRate() > best.getRefreshRate()) {
                best = m;
            }
        }
        WindowManager.LayoutParams lp = window.getAttributes();
        lp.preferredDisplayModeId = best.getModeId();
        lp.preferredRefreshRate = best.getRefreshRate();
        window.setAttributes(lp);
    }

    private void download(String url, String userAgent, String contentDisposition, String mimeType) {
        if (url == null || !url.startsWith("https://")) {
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

    /** Called from portal-app.js. */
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
                if (full) return;
                Window w = getWindow();
                w.getDecorView().setBackgroundColor(c);
                if (Build.VERSION.SDK_INT < 35) {
                    w.setStatusBarColor(c);
                    w.setNavigationBarColor(c);
                }
                WindowInsetsControllerCompat ctl = WindowCompat.getInsetsController(w, w.getDecorView());
                ctl.setAppearanceLightStatusBars(darkIcons);
                ctl.setAppearanceLightNavigationBars(darkIcons);
            });
        }

        @JavascriptInterface
        public void tick(boolean longPress) {
            int kind = longPress ? HapticFeedbackConstants.LONG_PRESS : HapticFeedbackConstants.KEYBOARD_TAP;
            runOnUiThread(() -> bridge.getWebView().performHapticFeedback(kind));
        }

        /** The live MT5 screen goes full screen: no system bars, sideways, screen stays on. */
        @JavascriptInterface
        public void fullScreen(boolean on) {
            runOnUiThread(() -> {
                full = on;
                getWindow().getDecorView().setBackgroundColor(Color.BLACK);
                immersive(on);
                if (on) setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                else defaultOrientation();
            });
        }

        /** Once signed in: ask for notifications (Android 13+ asks once; later it is in Settings). */
        @JavascriptInterface
        public void signedIn() {
            runOnUiThread(() -> {
                lastAccountCheck = 0;
                if (
                    Build.VERSION.SDK_INT >= 33 &&
                    ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                ) {
                    ActivityCompat.requestPermissions(MainActivity.this, new String[] { Manifest.permission.POST_NOTIFICATIONS }, ASK_NOTIFICATIONS);
                }
            });
        }

        @JavascriptInterface
        public boolean notificationsOn() {
            return Notifier.allowed(MainActivity.this);
        }
    }
}
