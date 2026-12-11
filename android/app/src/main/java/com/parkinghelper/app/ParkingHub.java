package com.parkinghelper.app;

import android.Manifest;
import android.app.PendingIntent;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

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
 * A ride ending asks immediately. The pin coordinates are captured then.
 * Trail samples are balanced, one per minute, kept two hours.
 */
public final class ParkingHub {
    static final long PARK_REMIND_MS = 3 * 60 * 1000L;
    static final long STOP_UPGRADE_MS = 8 * 1000L;
    static final long RETENTION_MS = 2 * 60 * 60 * 1000L;
    static final long SAMPLE_BUCKET_MS = 60 * 1000L;
    static final String PREFS = "parking_monitor";

    private static final String PHASE_IDLE = "idle";
    private static final String PHASE_RIDING = "riding";
    private static final String PHASE_STOP = "pending-stop";

    private static ParkingMonitorPlugin plugin;
    private static boolean resumed;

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
        int[] rideTypes = new int[] { DetectedActivity.IN_VEHICLE, DetectedActivity.ON_BICYCLE };
        for (int type : rideTypes) {
            transitions.add(new ActivityTransition.Builder()
                .setActivityType(type)
                .setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_EXIT)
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
        if (PHASE_RIDING.equals(phase) || PHASE_STOP.equals(phase) || hasFineLocation(context)) {
            ParkingLocationService.start(context);
        }
        long since = prefs(context).getLong("pendingSince", 0L);
        if (PHASE_STOP.equals(phase) && since > 0L) {
            scheduleConfirm(context, PARK_REMIND_MS - (System.currentTimeMillis() - since));
        }
    }

    static void onTransition(Context context, Intent intent) {
        if (!ActivityTransitionResult.hasResult(intent)) return;
        ActivityTransitionResult result = ActivityTransitionResult.extractResult(intent);
        if (result == null) return;
        for (ActivityTransitionEvent event : result.getTransitionEvents()) {
            int activity = event.getActivityType();
            boolean ride = activity == DetectedActivity.IN_VEHICLE || activity == DetectedActivity.ON_BICYCLE;
            boolean walk = activity == DetectedActivity.WALKING || activity == DetectedActivity.ON_FOOT;
            boolean still = activity == DetectedActivity.STILL;
            int transition = event.getTransitionType();
            if (transition == ActivityTransition.ACTIVITY_TRANSITION_ENTER && ride) {
                onRideStarted(context);
            } else if (transition == ActivityTransition.ACTIVITY_TRANSITION_ENTER && walk) {
                onMotion(context, true);
            } else if (transition == ActivityTransition.ACTIVITY_TRANSITION_ENTER && still) {
                onMotion(context, false);
            } else if (transition == ActivityTransition.ACTIVITY_TRANSITION_EXIT && ride) {
                onMotion(context, false);
            }
        }
    }

    static synchronized void onRideStarted(Context context) {
        String phase = prefs(context).getString("phase", PHASE_IDLE);
        boolean pending = PHASE_STOP.equals(phase);
        if (pending || !PHASE_RIDING.equals(phase)) cancelConfirm(context);
        if (pending) {
            dismissOpenPrompt(context);
            ParkingLog.event(context, "ride-resumed", "cancelled wait");
        } else if (!PHASE_RIDING.equals(phase)) {
            ParkingLog.event(context, "ride-started", "");
        }
        prefs(context).edit().putString("phase", PHASE_RIDING).remove("pendingSince").apply();
        ParkingLocationService.start(context);
    }

    /** walk true = dismount on foot. false = still, including a red light. */
    static synchronized void onMotion(Context context, boolean walk) {
        String phase = prefs(context).getString("phase", PHASE_IDLE);
        boolean riding = PHASE_RIDING.equals(phase);
        boolean pending = PHASE_STOP.equals(phase);
        if (!riding && !pending) return;
        if (pending) return;
        long now = System.currentTimeMillis();
        beginRest(context, now);
        prefs(context).edit().putString("phase", PHASE_STOP).putLong("pendingSince", now).apply();
        ParkingLog.event(context, "stop-detected", "since=" + now + " walk=" + walk);
        scheduleConfirm(context, PARK_REMIND_MS);
    }

    private static void beginRest(Context context, long now) {
        String id = "dec-" + now;
        JSObject data = promptObject(id, now);
        data.put("type", "rest");
        prefs(context).edit().putString("decision", data.toString()).putLong("restAt", now).apply();
        captureStopLocation(context, id, now);
        if (prefs(context).contains("fixLat")) {
            rememberStopCandidate(
                context,
                Double.longBitsToDouble(prefs(context).getLong("fixLat", 0L)),
                Double.longBitsToDouble(prefs(context).getLong("fixLng", 0L)),
                now
            );
        }
        ParkingMonitorPlugin current = plugin;
        if (current != null && resumed) current.emit("decision", data);
    }

    private static void scheduleConfirm(Context context, long delayMs) {
        cancelConfirm(context);
        long delay = Math.max(0L, delayMs);
        long since = prefs(context).getLong("pendingSince", 0L);
        long when = System.currentTimeMillis() + delay;
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        PendingIntent pending = alarmIntent(context, since);
        String mode = "inexact";
        try {
            boolean exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms();
            if (exact && Build.VERSION.SDK_INT >= 23) {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, pending);
                mode = "exact";
            } else if (Build.VERSION.SDK_INT >= 23) {
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, pending);
            } else {
                alarms.setExact(AlarmManager.RTC_WAKEUP, when, pending);
                mode = "exact";
            }
        } catch (SecurityException err) {
            if (Build.VERSION.SDK_INT >= 23) {
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, pending);
            } else {
                alarms.set(AlarmManager.RTC_WAKEUP, when, pending);
            }
            mode = "inexact-fallback";
        }
        ParkingLog.event(context, "reminder-scheduled", mode + " at=" + when + " since=" + since);
    }

    private static void cancelConfirm(Context context) {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        alarms.cancel(alarmIntent(context, prefs(context).getLong("pendingSince", 0L)));
    }

    private static PendingIntent alarmIntent(Context context, long since) {
        Intent intent = new Intent(context, ParkingAlarmReceiver.class);
        intent.setAction(ParkingAlarmReceiver.ACTION);
        intent.putExtra(ParkingAlarmReceiver.EXTRA_SINCE, since);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, 77, intent, flags);
    }

    static synchronized void onAlarm(Context context, long since) {
        String phase = prefs(context).getString("phase", PHASE_IDLE);
        long pending = prefs(context).getLong("pendingSince", 0L);
        if (!PHASE_STOP.equals(phase) || (since != 0L && pending != since)) {
            ParkingLog.event(context, "reminder-skipped", "phase=" + phase + " alarm=" + since + " pending=" + pending);
            return;
        }
        ParkingLog.event(context, "reminder-fired", "since=" + since);
        publishConfirmedPrompt(context);
    }

    static synchronized void publishConfirmedPrompt(Context context) {
        String phase = prefs(context).getString("phase", PHASE_IDLE);
        if (!PHASE_STOP.equals(phase)) return;
        cancelConfirm(context);
        prefs(context).edit().putString("phase", PHASE_IDLE).remove("pendingSince").apply();
        String raw = prefs(context).getString("decision", "");
        JSObject data;
        try {
            org.json.JSONObject json = new org.json.JSONObject(raw == null || raw.isEmpty() ? "{}" : raw);
            if (!json.has("id")) json.put("id", "dec-" + System.currentTimeMillis());
            long detectedAt = json.has("detectedAt") ? json.getLong("detectedAt") : prefs(context).getLong("restAt", System.currentTimeMillis());
            json.put("detectedAt", detectedAt);
            json.put("type", "prompt");
            json.put("text", "要記住停車位置嗎？");
            json.put("accept", "記");
            json.put("dismiss", "不用");
            prefs(context).edit().putString("decision", json.toString()).apply();
            data = JSObject.fromJSONObject(json);
        } catch (Exception err) {
            data = promptObject("dec-" + System.currentTimeMillis(), System.currentTimeMillis());
            prefs(context).edit().putString("decision", data.toString()).apply();
        }
        ParkingLog.event(context, "reminder-sent", data.getString("id", ""));
        deliverPrompt(context, data, true);
        ParkingLocationService.scheduleStop(context);
    }

    private static JSObject promptObject(String id, long detectedAt) {
        JSObject data = new JSObject();
        data.put("id", id);
        data.put("type", "prompt");
        data.put("text", "要記住停車位置嗎？");
        data.put("accept", "記");
        data.put("dismiss", "不用");
        data.put("detectedAt", detectedAt);
        return data;
    }

    private static void deliverPrompt(Context context, JSObject data, boolean notify) {
        ParkingMonitorPlugin current = plugin;
        if (current != null && resumed) {
            current.emit("decision", data);
            ParkingLog.event(context, "reminder-dialog", data.getString("id", ""));
        } else if (notify && "prompt".equals(data.getString("type"))) {
            ParkingLocationService.showPinNotification(context, data);
        }
    }

    private static void captureStopLocation(Context context, String id, long detectedAt) {
        if (!hasFineLocation(context)) return;
        com.google.android.gms.location.FusedLocationProviderClient fused =
            com.google.android.gms.location.LocationServices.getFusedLocationProviderClient(context);
        try {
            fused.getLastLocation().addOnSuccessListener(loc -> considerStopFix(context, id, detectedAt, loc));
            fused.getCurrentLocation(com.google.android.gms.location.Priority.PRIORITY_HIGH_ACCURACY, null)
                .addOnSuccessListener(loc -> considerStopFix(context, id, detectedAt, loc));
        } catch (SecurityException ignored) {
            /* the prompt stays up; 記 explains that the stop was not captured */
        }
    }

    static synchronized void considerStopFix(Context context, String id, long detectedAt, android.location.Location loc) {
        if (loc == null) return;
        String raw = prefs(context).getString("decision", "");
        if (raw == null || raw.isEmpty()) return;
        try {
            org.json.JSONObject json = new org.json.JSONObject(raw);
            if (!id.equals(json.optString("id"))) return;
            String type = json.optString("type");
            boolean accepted = json.optBoolean("accepted");
            if (!"prompt".equals(type) && !"confirmed-pin".equals(type) && !"rest".equals(type)) return;
            boolean has = json.has("lat") && !json.isNull("lat");
            boolean knownSlow = loc.hasSpeed() && loc.getSpeed() >= 0f && loc.getSpeed() <= 1f;
            boolean takenAtDetection = loc.getTime() >= detectedAt - 3000L;
            boolean withinUpgrade = System.currentTimeMillis() - detectedAt <= STOP_UPGRADE_MS;
            boolean open = "prompt".equals(type) || "rest".equals(type);
            boolean replace = !has ? (takenAtDetection || knownSlow) : (withinUpgrade && knownSlow && open);
            if ("confirmed-pin".equals(type) && !has) replace = takenAtDetection || knownSlow;
            if (!replace) return;
            json.put("lat", loc.getLatitude());
            json.put("lng", loc.getLongitude());
            rememberStopCandidate(context, loc.getLatitude(), loc.getLongitude(), detectedAt);
            if (loc.hasAccuracy()) json.put("accuracy", loc.getAccuracy());
            json.put("t", loc.getTime());
            if (loc.hasSpeed()) json.put("speed", loc.getSpeed());
            if (accepted && "prompt".equals(json.optString("type"))) json.put("type", "confirmed-pin");
            prefs(context).edit().putString("decision", json.toString()).apply();
            JSObject data = JSObject.fromJSONObject(json);
            ParkingMonitorPlugin current = plugin;
            if (current != null) current.emit("decision", data);
        } catch (Exception ignored) {
            /* keep the prompt without coordinates */
        }
    }

    static void dismissOpenPrompt(Context context) {
        String raw = prefs(context).getString("decision", "");
        if (raw == null || raw.isEmpty()) return;
        try {
            org.json.JSONObject json = new org.json.JSONObject(raw);
            String type = json.optString("type");
            if (json.optBoolean("accepted")) return;
            if (!"prompt".equals(type) && !"rest".equals(type)) return;
            prefs(context).edit().remove("decision").apply();
            ParkingLocationService.cancelPinNotification(context);
            JSObject cancel = new JSObject();
            cancel.put("type", "cancel-prompt");
            cancel.put("id", json.optString("id"));
            ParkingMonitorPlugin current = plugin;
            if (current != null) current.emit("decision", cancel);
        } catch (Exception ignored) {
            prefs(context).edit().remove("decision").apply();
        }
    }

    static void confirmPin(Context context) {
        String raw = prefs(context).getString("decision", "");
        if (raw == null || raw.isEmpty()) return;
        try {
            JSONObject json = new JSONObject(raw);
            json.put("accepted", true);
            boolean hasFix = json.has("lat") && !json.isNull("lat");
            if (hasFix) json.put("type", "confirmed-pin");
            prefs(context).edit().putString("decision", json.toString()).apply();
            if (hasFix) {
                ParkingMonitorPlugin current = plugin;
                if (current != null) current.emit("decision", JSObject.fromJSONObject(json));
            }
        } catch (Exception ignored) {
            prefs(context).edit().remove("decision").apply();
        }
        ParkingLocationService.cancelPinNotification(context);
    }

    static void rememberLaunch(Context context, Intent intent) {
        if (intent == null || !"com.parkinghelper.app.OPEN_PARK".equals(intent.getAction())) return;
        try {
            org.json.JSONObject json = new org.json.JSONObject();
            json.put("id", intent.getStringExtra("decisionId"));
            json.put("type", "prompt");
            json.put("text", "要記住停車位置嗎？");
            json.put("accept", "記");
            json.put("dismiss", "不用");
            if (intent.hasExtra("lat")) json.put("lat", intent.getDoubleExtra("lat", 0d));
            if (intent.hasExtra("lng")) json.put("lng", intent.getDoubleExtra("lng", 0d));
            if (intent.hasExtra("detectedAt")) json.put("detectedAt", intent.getLongExtra("detectedAt", 0L));
            prefs(context).edit().putString("launch", json.toString()).apply();
            ParkingLog.event(context, "reminder-opened", intent.getStringExtra("decisionId"));
        } catch (Exception ignored) {
            ParkingLog.event(context, "reminder-opened", "unreadable");
        }
    }

    static JSObject consumeLaunch(Context context) {
        String raw = prefs(context).getString("launch", "");
        prefs(context).edit().remove("launch").apply();
        if (raw == null || raw.isEmpty()) return null;
        try {
            return JSObject.fromJSONObject(new org.json.JSONObject(raw));
        } catch (Exception err) {
            return null;
        }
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
        Float speed = motionSpeed(context, loc);
        rememberFix(context, loc);
        if (speed == null) return;
        if (speed >= 2.5f) onRideStarted(context);
        else if (speed <= 0.7f) onMotion(context, false);
        else onMotion(context, true);
    }

    /** Speed is often missing once the vehicle is still. Infer it from the last fix. */
    private static Float motionSpeed(Context context, android.location.Location loc) {
        if (loc.hasSpeed() && loc.getSpeed() >= 0f) return loc.getSpeed();
        SharedPreferences store = prefs(context);
        if (!store.contains("fixLat")) return null;
        float[] distance = new float[1];
        android.location.Location.distanceBetween(
            Double.longBitsToDouble(store.getLong("fixLat", 0L)),
            Double.longBitsToDouble(store.getLong("fixLng", 0L)),
            loc.getLatitude(),
            loc.getLongitude(),
            distance
        );
        long elapsed = loc.getTime() - store.getLong("fixAt", 0L);
        if (elapsed < 5000L) return null;
        return distance[0] / (elapsed / 1000f);
    }

    private static void rememberFix(Context context, android.location.Location loc) {
        prefs(context).edit()
            .putLong("fixLat", Double.doubleToRawLongBits(loc.getLatitude()))
            .putLong("fixLng", Double.doubleToRawLongBits(loc.getLongitude()))
            .putLong("fixAt", loc.getTime())
            .apply();
    }

    static void rememberStopCandidate(Context context, double lat, double lng, long detectedAt) {
        prefs(context).edit()
            .putLong("stopAt", detectedAt)
            .putLong("stopLat", Double.doubleToRawLongBits(lat))
            .putLong("stopLng", Double.doubleToRawLongBits(lng))
            .apply();
    }

    static JSObject recentStop(Context context) {
        SharedPreferences store = prefs(context);
        long at = store.getLong("stopAt", 0L);
        if (at <= 0L || System.currentTimeMillis() - at > 30L * 60L * 1000L) return null;
        if (!store.contains("stopLat") || !store.contains("stopLng")) return null;
        JSObject stop = new JSObject();
        stop.put("lat", Double.longBitsToDouble(store.getLong("stopLat", 0L)));
        stop.put("lng", Double.longBitsToDouble(store.getLong("stopLng", 0L)));
        stop.put("detectedAt", at);
        return stop;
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
