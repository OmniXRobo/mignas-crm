package com.omnixglobalai.portal;

import android.content.Context;
import android.content.SharedPreferences;
import android.text.TextUtils;
import android.webkit.CookieManager;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.NumberFormat;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Currency;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Looks at the client's portal the way the portal page does (same sign-in cookies, same API) and
 * turns what changed since the last look into notifications: trades opened and closed on our live
 * accounts, orders whose payment was confirmed or refused, new licences, and licences about to end.
 *
 * The first look after install (or after another client signs in) only remembers what is there,
 * so nobody gets a burst of old news.
 */
final class PortalWatcher {

    private static final String PREFS = "portal-watch";
    private static final int TIMEOUT_MS = 15_000;
    private static final int KEEP_DEALS = 80;
    private static final long DAY_MS = 24L * 60 * 60 * 1000;
    /** More new trades than this in one look become one summary notification. */
    private static final int SUMMARY_OVER = 3;

    private PortalWatcher() {}

    /**
     * One look at the portal. {@code mayRefresh} is true only while the app is in the background:
     * in the foreground the portal page renews the sign-in itself, and two renewals at once would
     * sign the client out.
     */
    static synchronized void check(Context c, boolean mayRefresh, boolean account) {
        try {
            Http live = get(Portal.API + "/store/live");
            if (live.status == 401 && mayRefresh && refresh()) live = get(Portal.API + "/store/live");
            if (live.status != 200) return;
            SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            if (account) {
                Http me = get(Portal.API + "/me");
                if (me.status == 200) {
                    String id = new JSONObject(me.body).optString("id");
                    if (!id.equals(p.getString("me", ""))) {
                        // Another client on this phone: start from what they have now.
                        p.edit().clear().putString("me", id).apply();
                    }
                    checkOrders(c, p);
                    checkLicences(c, p);
                }
            }
            if (p.contains("me")) checkTrades(c, p, new JSONArray(live.body));
        } catch (IOException | JSONException | RuntimeException e) {
            // Offline, or the portal answered something unexpected: try again on the next look.
        }
    }

    // ── Trades on our live accounts ──

    private static void checkTrades(Context c, SharedPreferences p, JSONArray feeds) throws JSONException {
        SharedPreferences.Editor e = p.edit();
        for (int i = 0; i < feeds.length(); i++) {
            JSONObject feed = feeds.getJSONObject(i);
            JSONObject snap = feed.optJSONObject("snapshot");
            if (snap == null) continue;
            String feedId = feed.getString("id");
            String name = feed.optString("name");
            String currency = snap.getJSONObject("account").optString("currency", "USD");
            JSONArray positions = snap.optJSONArray("positions");
            JSONArray deals = snap.optJSONArray("deals");
            if (positions == null) positions = new JSONArray();
            if (deals == null) deals = new JSONArray();

            String posKey = "pos:" + feedId;
            String dealKey = "deal:" + feedId;
            boolean first = !p.contains(posKey);
            Set<String> knownPos = split(p.getString(posKey, ""));
            Set<String> knownDeals = split(p.getString(dealKey, ""));

            List<JSONObject> opened = new ArrayList<>();
            List<String> posNow = new ArrayList<>();
            for (int k = 0; k < positions.length(); k++) {
                JSONObject pos = positions.getJSONObject(k);
                String t = pos.getString("ticket");
                posNow.add(t);
                if (!first && !knownPos.contains(t)) opened.add(pos);
            }
            List<JSONObject> closed = new ArrayList<>();
            List<String> dealsNow = new ArrayList<>();
            for (int k = 0; k < deals.length(); k++) {
                JSONObject d = deals.getJSONObject(k);
                String t = d.getString("ticket");
                if (dealsNow.size() < KEEP_DEALS) dealsNow.add(t);
                // Deals that open a trade carry no profit; the ones that close it do.
                if (!first && !knownDeals.contains(t) && d.optDouble("profit", 0) != 0) closed.add(d);
            }
            e.putString(posKey, TextUtils.join(",", posNow));
            e.putString(dealKey, TextUtils.join(",", dealsNow));

            int fresh = opened.size() + closed.size();
            if (fresh == 0) continue;
            if (fresh > SUMMARY_OVER) {
                Notifier.post(c, Notifier.TRADES, "trades:" + feedId, c.getString(R.string.trades_many, fresh, name), c.getString(R.string.trades_many_body), "/");
                continue;
            }
            for (JSONObject pos : opened) {
                boolean buy = "buy".equals(pos.optString("type"));
                String title = c.getString(buy ? R.string.trade_opened_buy : R.string.trade_opened_sell, pos.optString("symbol"), lots(pos.optDouble("volume")));
                String body = c.getString(R.string.trade_opened_body, name, price(pos.optDouble("openPrice")));
                Notifier.post(c, Notifier.TRADES, "trade:" + feedId + ":" + pos.getString("ticket"), title, body, "/");
            }
            for (JSONObject d : closed) {
                double profit = d.optDouble("profit");
                String title = profit > 0
                    ? c.getString(R.string.trade_profit, money(profit, currency), d.optString("symbol"))
                    : c.getString(R.string.trade_loss, money(profit, currency), d.optString("symbol"));
                Notifier.post(c, Notifier.TRADES, "deal:" + feedId + ":" + d.getString("ticket"), title, c.getString(R.string.trade_closed_body, name), "/");
            }
        }
        e.apply();
    }

    // ── The client's own orders and licences ──

    private static void checkOrders(Context c, SharedPreferences p) throws IOException, JSONException {
        Http r = get(Portal.API + "/store/orders");
        if (r.status != 200) return;
        JSONArray orders = new JSONArray(r.body);
        boolean first = !p.contains("orders");
        JSONObject known = new JSONObject(p.getString("orders", "{}"));
        JSONObject now = new JSONObject();
        for (int i = 0; i < orders.length(); i++) {
            JSONObject o = orders.getJSONObject(i);
            String id = o.getString("id");
            String status = o.getString("status");
            now.put(id, status);
            String was = known.optString(id, null);
            if (first || was == null || was.equals(status)) continue;
            int title;
            switch (status) {
                case "paid":
                    title = R.string.order_paid;
                    break;
                case "verifying":
                    title = R.string.order_verifying;
                    break;
                case "rejected":
                    title = R.string.order_rejected;
                    break;
                case "cancelled":
                    title = R.string.order_cancelled;
                    break;
                default:
                    continue;
            }
            String product = o.optJSONObject("product") != null ? o.getJSONObject("product").optString("name") : "";
            Notifier.post(c, Notifier.ACCOUNT, "order:" + id, c.getString(title), product, "/orders");
        }
        p.edit().putString("orders", now.toString()).apply();
    }

    private static void checkLicences(Context c, SharedPreferences p) throws IOException, JSONException {
        Http r = get(Portal.API + "/store/licences");
        if (r.status != 200) return;
        JSONArray licences = new JSONArray(r.body);
        boolean first = !p.contains("licences");
        JSONObject known = new JSONObject(p.getString("licences", "{}"));
        JSONObject now = new JSONObject();
        Set<String> warned = split(p.getString("warned", ""));
        Set<String> warnedNow = new HashSet<>();
        long today = System.currentTimeMillis();
        for (int i = 0; i < licences.length(); i++) {
            JSONObject l = licences.getJSONObject(i);
            String id = l.getString("id");
            String status = l.getString("status");
            now.put(id, status);
            String product = l.optJSONObject("product") != null ? l.getJSONObject("product").optString("name") : "";
            String was = known.optString(id, null);
            if (!first && was == null && "active".equals(status)) {
                Notifier.post(c, Notifier.ACCOUNT, "licence:" + id, c.getString(R.string.licence_new), c.getString(R.string.licence_new_body, product), "/licences");
            } else if (!first && "active".equals(was) && "expired".equals(status)) {
                Notifier.post(c, Notifier.ACCOUNT, "licence:" + id, c.getString(R.string.licence_expired), c.getString(R.string.licence_expired_body, product), "/licences");
            }
            String ends = l.optString("expiresAt", "");
            if (!"active".equals(status) || ends.isEmpty() || "null".equals(ends)) continue;
            long end = iso(ends);
            if (end <= 0) continue;
            long left = end - today;
            String mark = id + "@" + ends;
            if (left > 0 && left <= 3 * DAY_MS) {
                warnedNow.add(mark);
                if (!warned.contains(mark)) {
                    int days = (int) Math.max(1, Math.ceil(left / (double) DAY_MS));
                    Notifier.post(c, Notifier.ACCOUNT, "ending:" + id, c.getString(R.string.licence_ending), c.getString(R.string.licence_ending_body, product, days), "/licences");
                }
            }
        }
        p.edit().putString("licences", now.toString()).putString("warned", TextUtils.join(",", warnedNow)).apply();
    }

    // ── HTTP with the portal's own sign-in cookies ──

    private static final class Http {

        final int status;
        final String body;

        Http(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    private static HttpURLConnection open(String url, String method) throws IOException {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setRequestMethod(method);
        con.setConnectTimeout(TIMEOUT_MS);
        con.setReadTimeout(TIMEOUT_MS);
        con.setInstanceFollowRedirects(false);
        con.setUseCaches(false);
        con.setRequestProperty("Accept", "application/json");
        con.setRequestProperty("Accept-Language", Locale.getDefault().getLanguage());
        String cookie = CookieManager.getInstance().getCookie(url);
        if (cookie != null) con.setRequestProperty("Cookie", cookie);
        return con;
    }

    private static Http get(String url) throws IOException {
        HttpURLConnection con = open(url, "GET");
        try {
            int status = con.getResponseCode();
            return new Http(status, status == 200 ? read(con.getInputStream()) : "");
        } finally {
            con.disconnect();
        }
    }

    /** Renews the 15-minute sign-in with the refresh cookie and stores the new cookies for the app. */
    private static boolean refresh() throws IOException {
        CookieManager cm = CookieManager.getInstance();
        String have = cm.getCookie(Portal.REFRESH_URL);
        if (have == null || !have.contains("fd_prt=")) return false;
        HttpURLConnection con = open(Portal.REFRESH_URL, "POST");
        try {
            con.setDoOutput(true);
            con.setFixedLengthStreamingMode(0);
            con.getOutputStream().close();
            int status = con.getResponseCode();
            if (status != 204 && status != 200) return false;
            boolean stored = false;
            for (Map.Entry<String, List<String>> h : con.getHeaderFields().entrySet()) {
                if (h.getKey() == null || !"set-cookie".equalsIgnoreCase(h.getKey())) continue;
                for (String v : h.getValue()) {
                    cm.setCookie(Portal.REFRESH_URL, v);
                    stored = true;
                }
            }
            cm.flush();
            return stored;
        } finally {
            con.disconnect();
        }
    }

    private static String read(InputStream in) throws IOException {
        try (InputStream s = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = s.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    // ── Formatting ──

    private static Set<String> split(String s) {
        Set<String> out = new HashSet<>();
        if (s.isEmpty()) return out;
        for (String x : s.split(",")) if (!x.isEmpty()) out.add(x);
        return out;
    }

    private static String lots(double v) {
        return String.format(Locale.US, "%.2f", v);
    }

    private static String price(double v) {
        BigDecimal b = BigDecimal.valueOf(v).setScale(5, RoundingMode.HALF_UP).stripTrailingZeros();
        return b.scale() < 2 ? b.setScale(2).toPlainString() : b.toPlainString();
    }

    private static String money(double v, String currency) {
        NumberFormat f = NumberFormat.getCurrencyInstance(Locale.US);
        try {
            f.setCurrency(Currency.getInstance(currency));
        } catch (IllegalArgumentException e) {
            // Unknown code: dollars, the accounts' usual currency.
        }
        return f.format(Math.abs(v)).replace("-", "");
    }

    private static long iso(String s) {
        // The API sends Date.toISOString(): 2026-10-12T08:00:00.000Z
        for (String pattern : new String[] { "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", "yyyy-MM-dd'T'HH:mm:ss'Z'" }) {
            SimpleDateFormat f = new SimpleDateFormat(pattern, Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            try {
                return f.parse(s).getTime();
            } catch (ParseException | NullPointerException e) {
                // Try the next shape.
            }
        }
        return 0;
    }
}
