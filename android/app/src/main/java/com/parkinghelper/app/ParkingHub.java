package com.parkinghelper.app;

import android.Manifest;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.google.android.gms.location.ActivityRecognition;
import com.google.android.gms.location.ActivityTransition;
import com.google.android.gms.location.ActivityTransitionEvent;
import com.google.android.gms.location.ActivityTransitionRequest;
import com.google.android.gms.location.ActivityTransitionResult;
import com.google.android.gms.location.DetectedActivity;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.tasks.Task;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Same rules as js/activity-transition.js and js/rewind-buffer.js.
 * Ride (in vehicle or cycling) to walk/still, held two minutes.
 * Trail samples are balanced, one per minute, kept two hours.
 */
public final class ParkingHub {
    static final long STOP_HOLD_MS = 2 * 60 * 1000L;
    static final long RETENTION_MS = 2 * 60 * 60 * 1000L;
    static final long SAMPLE_BUCKET_MS = 60 * 1000L;
    static final String PREFS = "parking_monitor";

    private static final String PHASE_IDLE = "idle";
    private static final String PHASE_RIDING = "riding";
    private static final String PHASE_PENDING = "pending";

    private static ParkingMonitorPlugin plugin;
    private static boolean resumed;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static Runnable pendingRunnable;

    private ParkingHub() {}

    static synchronized void attach(ParkingMonitorPlugin next) {
        plugin = next;
    }

    static synchronized void detach(ParkingMonitorPlugin current) {
        if (plugin == current) plugin = null;
    }

    static synchronized void setResumed(boolean value) {
        resumed = value;
    }

    static synchronized boolean isResumed() {
        return resumed;
    }

    static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static void setVehicle(Context context, String type) {
        String vehicle = "car".equals(type) ? "car" : "motorcycle";
        prefs(context).edit().putString("vehicle", vehicle).apply();
    }

    static String vehicle(Context context) {
        return "car".equals(prefs(context).getString("vehicle", "motorcycle")) ? "car" : "motorcycle";
    }

    static Task<Void> registerTransitions(Context context) {
        List<ActivityTransition> transitions = new ArrayList<>();
        int[] types = new int[] {
            DetectedActivity.IN_VEHICLE,
            DetectedActivity.ON_BICYCLE,
            DetectedActivity.WALKING,
            DetectedActivity.ON_FOOT,
            DetectedActivity.STILL
        };
        for (int type : types) {
            transitions.add(new ActivityTransition.Builder()
                .setActivityType(type)
                .setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_ENTER)
                .build());
        }
        ActivityTransitionRequest request = new ActivityTransitionRequest(transitions);
        return ActivityRecognition.getClient(context).requestActivityTransitionUpdates(
            request,
            transitionIntent(context)
        );
    }

    static PendingIntent transitionIntent(Context context) {
        Intent intent = new Intent(context, ParkingTransitionReceiver.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
        return PendingIntent.getBroadcast(context, 41, intent, flags);
    }

    static void restore(Context context) {
        String phase = prefs(context).getString("phase", PHASE_IDLE);
        if (PHASE_RIDING.equals(phase) || PHASE_PENDING.equals(phase)) {
            ParkingLocationService.start(context);
        }
    }

    static void onTransition(Context context, Intent intent) {
        if (!ActivityTransitionResult.hasResult(intent)) return;
        ActivityTransitionResult result = ActivityTransitionResult.extractResult(intent);
        if (result == null) return;
        for (ActivityTransitionEvent event : result.getTransitionEvents()) {
            if (event.getTransitionType() != ActivityTransition.ACTIVITY_TRANSITION_ENTER) continue;
            onActivity(context, event.getActivityType());
        }
    }

    static synchronized void onActivity(Context context, int activityType) {
        boolean ride = activityType == DetectedActivity.IN_VEHICLE
            || activityType == DetectedActivity.ON_BICYCLE;
        boolean stop = activityType == DetectedActivity.WALKING
            || activityType == DetectedActivity.ON_FOOT
            || activityType == DetectedActivity.STILL;
        if (ride) {
            prefs(context).edit()
                .putString("phase", PHASE_RIDING)
                .putLong("pendingSince", 0L)
                .apply();
            cancelHold();
            ParkingLocationService.start(context);
            return;
        }
        String phase = prefs(context).getString("phase", PHASE_IDLE);
        if (stop && PHASE_RIDING.equals(phase)) {
            long now = System.currentTimeMillis();
            prefs(context).edit()
                .putString("phase", PHASE_PENDING)
                .putLong("pendingSince", now)
                .apply();
            ParkingLocationService.start(context);
            scheduleHold(context, STOP_HOLD_MS);
        }
    }

    static void scheduleHold(Context context, long delayMs) {
        cancelHold();
        long delay = Math.max(0L, delayMs);
        pendingRunnable = () -> fireDecision(context.getApplicationContext());
        MAIN.postDelayed(pendingRunnable, delay);
    }

    static void cancelHold() {
        if (pendingRunnable != null) MAIN.removeCallbacks(pendingRunnable);
        pendingRunnable = null;
    }

    /** Null when no stop is being held. Otherwise milliseconds left, which can be negative. */
    static Long holdDelay(Context context) {
        if (!PHASE_PENDING.equals(prefs(context).getString("phase", PHASE_IDLE))) return null;
        long since = prefs(context).getLong("pendingSince", 0L);
        if (since <= 0L) return null;
        return STOP_HOLD_MS - (System.currentTimeMillis() - since);
    }

    static void fireDecision(Context context) {
        String phase = prefs(context).getString("phase", PHASE_IDLE);
        if (!PHASE_PENDING.equals(phase)) return;
        prefs(context).edit().putString("phase", PHASE_IDLE).putLong("pendingSince", 0L).apply();
        cancelHold();
        String vehicle = vehicle(context);
        String id = "dec-" + System.currentTimeMillis();
        com.google.android.gms.location.FusedLocationProviderClient fused =
            com.google.android.gms.location.LocationServices.getFusedLocationProviderClient(context);
        if (!hasFineLocation(context)) {
            publishDecision(context, decisionObject(id, vehicle, null));
            return;
        }
        try {
            fused.getCurrentLocation(com.google.android.gms.location.Priority.PRIORITY_HIGH_ACCURACY, null)
                .addOnCompleteListener(task -> publishDecision(context, decisionObject(id, vehicle, task.getResult())));
        } catch (SecurityException err) {
            publishDecision(context, decisionObject(id, vehicle, null));
        }
    }

    private static JSObject decisionObject(String id, String vehicle, android.location.Location loc) {
        JSObject data = new JSObject();
        data.put("id", id);
        data.put("vehicle", vehicle);
        if ("motorcycle".equals(vehicle)) {
            data.put("type", "auto-pin");
            data.put("notify", "quiet");
        } else {
            data.put("type", "prompt");
            data.put("text", "要記住停車位置嗎？");
            data.put("accept", "記");
            data.put("dismiss", "不用");
        }
        if (loc != null) {
            data.put("lat", loc.getLatitude());
            data.put("lng", loc.getLongitude());
            if (loc.hasAccuracy()) data.put("accuracy", (double) loc.getAccuracy());
            data.put("t", loc.getTime());
        }
        return data;
    }

    static void publishDecision(Context context, JSObject data) {
        prefs(context).edit().putString("decision", data.toString()).apply();
        boolean delivered = false;
        ParkingMonitorPlugin current = plugin;
        if (current != null && resumed) {
            current.emit("decision", data);
            delivered = true;
        }
        if (!delivered || "prompt".equals(data.getString("type"))) {
            if (!resumed) ParkingLocationService.showPinNotification(context, data);
        } else if ("auto-pin".equals(data.getString("type")) && !resumed) {
            ParkingLocationService.showPinNotification(context, data);
        }
        ParkingLocationService.scheduleStop(context);
    }

    static void confirmPin(Context context) {
        String raw = prefs(context).getString("decision", "");
        if (raw == null || raw.isEmpty()) return;
        try {
            JSONObject json = new JSONObject(raw);
            json.put("type", "confirmed-pin");
            json.put("vehicle", "car");
            prefs(context).edit().putString("decision", json.toString()).apply();
            ParkingMonitorPlugin current = plugin;
            if (current != null) {
                JSObject data = JSObject.fromJSONObject(json);
                current.emit("decision", data);
            }
        } catch (Exception ignored) {
            prefs(context).edit().remove("decision").apply();
        }
        ParkingLocationService.cancelPinNotification(context);
    }

    static void dismissPin(Context context) {
        prefs(context).edit().remove("decision").apply();
        ParkingLocationService.cancelPinNotification(context);
    }

    static JSObject consumeDecision(Context context) {
        String raw = prefs(context).getString("decision", "");
        if (raw == null || raw.isEmpty()) return null;
        try {
            return JSObject.fromJSONObject(new JSONObject(raw));
        } catch (Exception err) {
            return null;
        }
    }

    static void ack(Context context, String id) {
        JSObject pending = consumeDecision(context);
        if (pending == null) return;
        if (id == null || id.equals(pending.getString("id"))) {
            prefs(context).edit().remove("decision").apply();
            ParkingLocationService.cancelPinNotification(context);
        }
    }

    static void addSamples(Context context, LocationResult result) {
        if (result == null) return;
        for (android.location.Location loc : result.getLocations()) addSample(context, loc);
    }

    static synchronized void addSample(Context context, android.location.Location loc) {
        if (loc == null) return;
        long now = System.currentTimeMillis();
        long cutoff = now - RETENTION_MS;
        JSONArray kept = new JSONArray();
        JSONObject replacement = null;
        long bucket = loc.getTime() / SAMPLE_BUCKET_MS;
        try {
            JSONArray existing = new JSONArray(prefs(context).getString("samples", "[]"));
            for (int i = 0; i < existing.length(); i++) {
                JSONObject item = existing.getJSONObject(i);
                long t = item.optLong("t");
                if (t < cutoff) continue;
                if (t / SAMPLE_BUCKET_MS == bucket) replacement = item;
                else kept.put(item);
            }
            JSONObject sample = sampleJson(loc);
            if (replacement != null && replacement.optLong("t") > loc.getTime()) sample = replacement;
            kept.put(sample);
        } catch (Exception err) {
            kept.put(sampleJson(loc));
        }
        prefs(context).edit().putString("samples", kept.toString()).apply();
        ParkingMonitorPlugin current = plugin;
        if (current != null) current.emit("sample", sampleObject(loc));
    }

    private static JSONObject sampleJson(android.location.Location loc) {
        JSONObject sample = new JSONObject();
        try {
            sample.put("t", loc.getTime());
            sample.put("lat", loc.getLatitude());
            sample.put("lng", loc.getLongitude());
            if (loc.hasAccuracy()) sample.put("accuracy", loc.getAccuracy());
        } catch (Exception ignored) {
            /* a bad sample is skipped by the web buffer */
        }
        return sample;
    }

    private static JSObject sampleObject(android.location.Location loc) {
        JSObject sample = new JSObject();
        sample.put("t", loc.getTime());
        sample.put("lat", loc.getLatitude());
        sample.put("lng", loc.getLongitude());
        if (loc.hasAccuracy()) sample.put("accuracy", loc.getAccuracy());
        return sample;
    }

    static JSArray drainSamples(Context context) {
        JSArray list = new JSArray();
        long cutoff = System.currentTimeMillis() - RETENTION_MS;
        try {
            JSONArray existing = new JSONArray(prefs(context).getString("samples", "[]"));
            for (int i = 0; i < existing.length(); i++) {
                JSONObject item = existing.getJSONObject(i);
                if (item.optLong("t") < cutoff) continue;
                list.put(JSObject.fromJSONObject(item));
            }
        } catch (Exception ignored) {
            /* empty trail */
        }
        return list;
    }

    static boolean hasFineLocation(Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    static boolean hasActivityPermission(Context context) {
        if (Build.VERSION.SDK_INT < 29) return true;
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACTIVITY_RECOGNITION)
            == PackageManager.PERMISSION_GRANTED;
    }
}
