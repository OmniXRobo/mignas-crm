package com.omnixglobalai.portal;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

/**
 * The app's two notification channels and one way to post to them. "Live trades" sounds once
 * without popping over what the client is doing; "Orders and licences" pops up, because it is
 * about their own money. Clients can mute either in the phone's settings.
 */
final class Notifier {

    static final String TRADES = "trades";
    static final String ACCOUNT = "account";
    static final String EXTRA_PATH = "omnix.path";

    private static Bitmap largeIcon;

    private Notifier() {}

    static void createChannels(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        AudioAttributes sound = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();

        NotificationChannel trades = new NotificationChannel(TRADES, c.getString(R.string.channel_trades), NotificationManager.IMPORTANCE_DEFAULT);
        trades.setDescription(c.getString(R.string.channel_trades_description));
        trades.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION), sound);
        trades.enableLights(true);
        trades.setLightColor(Color.parseColor("#34D399"));
        trades.setShowBadge(true);
        nm.createNotificationChannel(trades);

        NotificationChannel account = new NotificationChannel(ACCOUNT, c.getString(R.string.channel_account), NotificationManager.IMPORTANCE_HIGH);
        account.setDescription(c.getString(R.string.channel_account_description));
        account.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION), sound);
        account.enableVibration(true);
        account.setVibrationPattern(new long[] { 0, 160, 110, 160 });
        account.enableLights(true);
        account.setLightColor(Color.parseColor("#F5B82E"));
        account.setShowBadge(true);
        nm.createNotificationChannel(account);
    }

    static boolean allowed(Context c) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        return NotificationManagerCompat.from(c).areNotificationsEnabled();
    }

    /**
     * Posts or replaces notification {@code tag}. A tap opens the app on {@code path}, one of the
     * portal pages {@link Portal#isKnownPage} accepts.
     */
    static void post(Context c, String channel, String tag, String title, String body, String path) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) return;
        Intent open = new Intent(c, MainActivity.class)
            .setAction(Intent.ACTION_VIEW)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_PATH, path);
        PendingIntent tap = PendingIntent.getActivity(
            c,
            tag.hashCode(),
            open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, channel)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setColor(ContextCompat.getColor(c, R.color.notify))
            .setLargeIcon(icon(c))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(tap)
            .setCategory(ACCOUNT.equals(channel) ? NotificationCompat.CATEGORY_STATUS : NotificationCompat.CATEGORY_EVENT)
            .setPriority(ACCOUNT.equals(channel) ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_DEFAULT)
            .setGroup(channel);
        try {
            NotificationManagerCompat.from(c).notify(tag, 1, b.build());
        } catch (SecurityException e) {
            // Permission was withdrawn between the check and the post: nothing to show.
        }
    }

    private static synchronized Bitmap icon(Context c) {
        if (largeIcon == null) largeIcon = BitmapFactory.decodeResource(c.getResources(), R.drawable.notify_large);
        return largeIcon;
    }
}
