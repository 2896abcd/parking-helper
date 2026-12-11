package com.parkinghelper.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import androidx.core.app.NotificationCompat;

import com.getcapacitor.JSObject;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;

/**
 * Balanced fixes, once a minute, batched up to three minutes.
 * Started for a trip and stopped after the bike or car has been still.
 */
public class ParkingLocationService extends Service {
    static final int TRIP_NOTIFICATION = 42;
    static final int PIN_NOTIFICATION = 43;
    static final int ALERT_NOTIFICATION = 44;
    static final String CHANNEL_TRIP = "trip";
    static final String CHANNEL_PIN = "pin";
    /** New id. Android will not raise the importance of the old "pin" channel. */
    static final String CHANNEL_ALERT = "park-popup";
    /** Shown when the pop-up channel is off, so the question still reaches the shade. */
    static final String CHANNEL_NOTICE = "park-notice";
    static final int NOTICE_NOTIFICATION = 45;
    static final long IDLE_STOP_MS = 3 * 60 * 1000L;
    private static final long[] ALERT_VIBRATION = new long[] { 0, 280, 160, 280 };

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static Runnable stopRunnable;

    private LocationCallback callback;

    static void start(Context context) {
        Intent intent = new Intent(context, ParkingLocationService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
        } catch (Exception err) {
            /* Android 12+ can refuse a background start. The next foreground open retries. */
        }
    }

    static void scheduleStop(Context context) {
        if (stopRunnable != null) MAIN.removeCallbacks(stopRunnable);
        stopRunnable = () -> {
            Intent intent = new Intent(context, ParkingLocationService.class);
            intent.setAction("stop");
            try {
                context.startService(intent);
            } catch (Exception ignored) {
                context.stopService(new Intent(context, ParkingLocationService.class));
            }
        };
        MAIN.postDelayed(stopRunnable, IDLE_STOP_MS);
    }

    static void showPinNotification(Context context, JSObject data) {
        NotificationManager manager = (NotificationManager) context.getSystemService(NOTIFICATION_SERVICE);
        ensureChannels(context);
        boolean prompt = "prompt".equals(data.getString("type"));
        if (!prompt) {
            NotificationCompat.Builder quiet = new NotificationCompat.Builder(context, CHANNEL_TRIP)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle("已自動記下停車位置")
                .setContentText("停車小幫手已安靜記下這個位置。")
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_LOW);
            manager.notify(PIN_NOTIFICATION, quiet.build());
            return;
        }
        if (Build.VERSION.SDK_INT >= 24 && !manager.areNotificationsEnabled()) {
            ParkingLog.event(context, "reminder-no-permission", "notifications");
            return;
        }
        ensureAlertChannel(context);
        ensureNoticeChannel(context);
        boolean headsUp = headsUpEnabled(context);
        boolean locked = screenLockedOrOff(context);
        boolean full = headsUp && locked && canUseFullScreen(context);
        String channel = headsUp ? CHANNEL_ALERT : CHANNEL_NOTICE;
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channel)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle("要記住停車位置嗎？")
            .setContentText("按下「記」會存剛停下的位置。點一下可打開這次停車。")
            .setContentIntent(openAppIntent(context, data))
            .addAction(0, "記", actionIntent(context, "com.parkinghelper.app.PIN_YES"))
            .addAction(0, "不用", actionIntent(context, "com.parkinghelper.app.PIN_NO"))
            .setPriority(headsUp ? NotificationCompat.PRIORITY_MAX : NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setVibrate(ALERT_VIBRATION)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false);
        if (full) {
            builder.setFullScreenIntent(askScreenIntent(context, data), true);
            ParkingLog.event(context, "reminder-fullscreen", data.getString("id", ""));
        } else if (headsUp) {
            ParkingLog.event(context, locked ? "reminder-locked-banner" : "reminder-notification", data.getString("id", ""));
        } else {
            ParkingLog.event(context, "reminder-plain", data.getString("id", ""));
        }
        manager.notify(headsUp ? ALERT_NOTIFICATION : NOTICE_NOTIFICATION, builder.build());
    }

    static void cancelPinNotification(Context context) {
        NotificationManager manager = (NotificationManager) context.getSystemService(NOTIFICATION_SERVICE);
        if (manager == null) return;
        manager.cancel(PIN_NOTIFICATION);
        manager.cancel(ALERT_NOTIFICATION);
        manager.cancel(NOTICE_NOTIFICATION);
    }

    static boolean headsUpEnabled(Context context) {
        NotificationManager manager = (NotificationManager) context.getSystemService(NOTIFICATION_SERVICE);
        if (manager == null) return false;
        if (Build.VERSION.SDK_INT >= 24 && !manager.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT < 26) return true;
        ensureAlertChannel(context);
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL_ALERT);
        if (channel == null || channel.getImportance() < NotificationManager.IMPORTANCE_HIGH) return false;
        return channel.getSound() != null || channel.shouldVibrate();
    }

    private static boolean screenLockedOrOff(Context context) {
        android.os.PowerManager power = (android.os.PowerManager) context.getSystemService(POWER_SERVICE);
        boolean off = power == null || !power.isInteractive();
        android.app.KeyguardManager keyguard = (android.app.KeyguardManager) context.getSystemService(KEYGUARD_SERVICE);
        boolean locked = keyguard != null && keyguard.isKeyguardLocked();
        return off || locked;
    }

    static boolean canUseFullScreen(Context context) {
        if (Build.VERSION.SDK_INT < 34) return true;
        NotificationManager manager = (NotificationManager) context.getSystemService(NOTIFICATION_SERVICE);
        return manager != null && manager.canUseFullScreenIntent();
    }

    private static PendingIntent openAppIntent(Context context, JSObject data) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setAction("com.parkinghelper.app.OPEN_PARK");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        putParkExtras(intent, data);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(context, 78, intent, flags);
    }

    private static PendingIntent askScreenIntent(Context context, JSObject data) {
        Intent intent = new Intent(context, ParkingAskActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        putParkExtras(intent, data);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(context, 79, intent, flags);
    }

    private static void putParkExtras(Intent intent, JSObject data) {
        intent.putExtra("decisionId", data.getString("id", ""));
        try {
            if (data.has("lat")) intent.putExtra("lat", data.getDouble("lat"));
            if (data.has("lng")) intent.putExtra("lng", data.getDouble("lng"));
            if (data.has("detectedAt")) intent.putExtra("detectedAt", data.getLong("detectedAt"));
        } catch (Exception ignored) {
            /* the notification can still open the app without coordinates */
        }
    }

    private static PendingIntent actionIntent(Context context, String action) {
        Intent intent = new Intent(context, ParkingActionReceiver.class);
        intent.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, action.hashCode(), intent, flags);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannels(this);
        Notification notification = tripNotification("停下約 3 分鐘後會問要不要記住");
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(TRIP_NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(TRIP_NOTIFICATION, notification);
        }
        startUpdates();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "stop".equals(intent.getAction())) {
            stopUpdates();
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (stopRunnable != null) {
            MAIN.removeCallbacks(stopRunnable);
            stopRunnable = null;
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        stopUpdates();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startUpdates() {
        if (!ParkingHub.hasFineLocation(this) || callback != null) return;
        callback = new LocationCallback() {
            @Override
            public void onLocationResult(LocationResult result) {
                ParkingHub.addSamples(ParkingLocationService.this, result);
            }
        };
        LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_BALANCED_POWER_ACCURACY, 60_000L)
            .setMinUpdateIntervalMillis(60_000L)
            .setMaxUpdateDelayMillis(60_000L)
            .setWaitForAccurateLocation(false)
            .build();
        try {
            LocationServices.getFusedLocationProviderClient(this)
                .requestLocationUpdates(request, callback, Looper.getMainLooper());
        } catch (SecurityException err) {
            callback = null;
        }
    }

    private void stopUpdates() {
        if (callback == null) return;
        LocationServices.getFusedLocationProviderClient(this).removeLocationUpdates(callback);
        callback = null;
    }

    private Notification tripNotification(String text) {
        return new NotificationCompat.Builder(this, CHANNEL_TRIP)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle("停車小幫手")
            .setContentText(text)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build();
    }

    private static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = (NotificationManager) context.getSystemService(NOTIFICATION_SERVICE);
        if (manager == null) return;
        if (manager.getNotificationChannel(CHANNEL_TRIP) == null) {
            NotificationChannel trip = new NotificationChannel(CHANNEL_TRIP, "行程記錄", NotificationManager.IMPORTANCE_LOW);
            trip.setDescription("行程中每分鐘記一次位置，只留兩小時。");
            manager.createNotificationChannel(trip);
        }
        ensureAlertChannel(context);
    }

    static void ensureAlertChannel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = (NotificationManager) context.getSystemService(NOTIFICATION_SERVICE);
        if (manager == null) return;
        if (manager.getNotificationChannel(CHANNEL_ALERT) == null) {
            NotificationChannel alert = new NotificationChannel(
                CHANNEL_ALERT,
                "停車彈出提醒",
                NotificationManager.IMPORTANCE_HIGH
            );
            alert.setDescription("停下約 3 分鐘後，在畫面上彈出要不要記住。");
            alert.enableVibration(true);
            alert.setVibrationPattern(ALERT_VIBRATION);
            alert.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            alert.setSound(
                android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION),
                new android.media.AudioAttributes.Builder()
                    .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            );
            manager.createNotificationChannel(alert);
        }
        if (manager.getNotificationChannel(CHANNEL_PIN) != null) {
            manager.deleteNotificationChannel(CHANNEL_PIN);
        }
    }

    static void ensureNoticeChannel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = (NotificationManager) context.getSystemService(NOTIFICATION_SERVICE);
        if (manager == null || manager.getNotificationChannel(CHANNEL_NOTICE) != null) return;
        NotificationChannel notice = new NotificationChannel(
            CHANNEL_NOTICE,
            "停車詢問",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        notice.setDescription("彈出通知沒開時，停下約 3 分鐘後仍會出現在通知欄。");
        notice.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        notice.setSound(
            android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION),
            new android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
        );
        manager.createNotificationChannel(notice);
    }
}
