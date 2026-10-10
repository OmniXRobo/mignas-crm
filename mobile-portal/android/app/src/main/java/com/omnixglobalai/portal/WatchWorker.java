package com.omnixglobalai.portal;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.concurrent.TimeUnit;

/**
 * While the app is closed, Android wakes this about every 15 minutes (its shortest interval) to
 * look for new trades, payments and licences. It survives restarts of the phone.
 */
public class WatchWorker extends Worker {

    private static final String NAME = "portal-watch";

    public WatchWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    static void schedule(Context c) {
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(WatchWorker.class, 15, TimeUnit.MINUTES)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build();
        WorkManager.getInstance(c).enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.KEEP, req);
    }

    @NonNull
    @Override
    public Result doWork() {
        // The open app watches for itself (and renews the sign-in through the page).
        if (!MainActivity.inForeground) PortalWatcher.check(getApplicationContext(), true, true);
        return Result.success();
    }
}
