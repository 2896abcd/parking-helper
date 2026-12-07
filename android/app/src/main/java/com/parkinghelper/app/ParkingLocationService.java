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
    static final String CHANNEL_TRIP = "trip";
    static final String CHANNEL_PIN = "pin";
    static final long IDLE_STOP_MS = 3 * 60 * 1000L;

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
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, prompt ? CHANNEL_PIN : CHANNEL_TRIP)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle(prompt ? "要記住停車位置嗎？" : "已自動記下停車位置")
            .setContentText(prompt ? "記，或不用。" : "停車小幫手已安靜記下這個位置。")
            .setAutoCancel(true);
        if (prompt) {
            builder.setContentText("按下「記」會存剛停下的位置。")
                .addAction(0, "記", actionIntent(context, "com.parkinghelper.app.PIN_YES"))
                .addAction(0, "不用", actionIntent(context, "com.parkinghelper.app.PIN_NO"))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setDefaults(NotificationCompat.DEFAULT_ALL);
        } else {
            builder.setPriority(NotificationCompat.PRIORITY_LOW);
        }
        manager.notify(PIN_NOTIFICATION, builder.build());
    }

    static void cancelPinNotification(Context context) {
        NotificationManager manager = (NotificationManager) context.getSystemService(NOTIFICATION_SERVICE);
        if (manager != null) manager.cancel(PIN_NOTIFICATION);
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
        Notification notification = tripNotification("停下約 2 分鐘後會問要不要記住");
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
        if (manager.getNotificationChannel(CHANNEL_TRIP) == null) {
            NotificationChannel trip = new NotificationChannel(CHANNEL_TRIP, "行程記錄", NotificationManager.IMPORTANCE_LOW);
            trip.setDescription("行程中每分鐘記一次位置，只留兩小時。");
            manager.createNotificationChannel(trip);
        }
        if (manager.getNotificationChannel(CHANNEL_PIN) == null) {
            NotificationChannel pin = new NotificationChannel(CHANNEL_PIN, "停車提醒", NotificationManager.IMPORTANCE_HIGH);
            pin.setDescription("停下約 2 分鐘後詢問要不要記住停車位置。");
            pin.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            manager.createNotificationChannel(pin);
        }
    }
}
