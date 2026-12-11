package com.parkinghelper.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "ParkingMonitor",
    permissions = {
        @Permission(
            strings = {
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.ACCESS_FINE_LOCATION
            },
            alias = "location"
        ),
        @Permission(strings = { Manifest.permission.ACTIVITY_RECOGNITION }, alias = "activity"),
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications"),
        @Permission(strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }, alias = "background")
    }
)
public class ParkingMonitorPlugin extends Plugin {
    @Override
    public void load() {
        ParkingHub.attach(this);
    }

    @Override
    protected void handleOnResume() {
        ParkingHub.setResumed(true);
        ParkingHub.restore(getContext());
        notifyListeners("resume", new JSObject());
    }

    @Override
    protected void handleOnPause() {
        ParkingHub.setResumed(false);
    }

    @Override
    protected void handleOnDestroy() {
        ParkingHub.detach(this);
    }

    void emit(String event, JSObject data) {
        notifyListeners(event, data);
    }

    @PluginMethod
    public void ensurePermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 && Build.VERSION.SDK_INT < 29) {
            requestPermissionForAlias("location", call, "afterForegroundPerms");
            return;
        }
        java.util.ArrayList<String> aliases = new java.util.ArrayList<>();
        aliases.add("location");
        if (Build.VERSION.SDK_INT >= 29) aliases.add("activity");
        if (Build.VERSION.SDK_INT >= 33) aliases.add("notifications");
        requestPermissionForAliases(aliases.toArray(new String[0]), call, "afterForegroundPerms");
    }

    @PermissionCallback
    private void afterForegroundPerms(PluginCall call) {
        if (getPermissionState("location") == PermissionState.GRANTED
            && Build.VERSION.SDK_INT >= 29
            && getPermissionState("background") != PermissionState.GRANTED) {
            requestPermissionForAlias("background", call, "afterBackground");
            return;
        }
        call.resolve();
    }

    @PermissionCallback
    private void afterBackground(PluginCall call) {
        call.resolve();
    }

    @PluginMethod
    public void start(PluginCall call) {
        ParkingHub.attach(this);
        if (ParkingHub.hasFineLocation(getContext())) {
            ParkingLocationService.start(getContext());
        }
        ParkingHub.restore(getContext());
        if (!ParkingHub.hasActivityPermission(getContext())) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("activity", false);
            ret.put("message", "using speed fallback");
            call.resolve(ret);
            return;
        }
        ParkingHub.registerTransitions(getContext())
            .addOnSuccessListener(unused -> {
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("activity", true);
                call.resolve(ret);
            })
            .addOnFailureListener(err -> {
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("activity", false);
                ret.put("message", err.getMessage());
                call.resolve(ret);
            });
    }

    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        android.content.Context context = getContext();
        String pkg = context.getPackageName();
        android.os.PowerManager power = (android.os.PowerManager) context.getSystemService(android.content.Context.POWER_SERVICE);
        if (power != null && power.isIgnoringBatteryOptimizations(pkg)) {
            JSObject ret = new JSObject();
            ret.put("already", true);
            call.resolve(ret);
            return;
        }
        android.content.Intent intent = new android.content.Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
        intent.setData(android.net.Uri.parse("package:" + pkg));
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            if (getActivity() != null) getActivity().startActivity(intent);
            else getContext().startActivity(intent);
        } catch (Exception err) {
            android.content.Intent fallback = new android.content.Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            fallback.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            if (getActivity() != null) getActivity().startActivity(fallback);
            else getContext().startActivity(fallback);
        }
        call.resolve();
    }

    @PluginMethod
    public void setVehicle(PluginCall call) {
        ParkingHub.setVehicle(getContext(), call.getString("type", "motorcycle"));
        call.resolve();
    }

    @PluginMethod
    public void drainSamples(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("samples", ParkingHub.drainSamples(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void consumeDecision(PluginCall call) {
        JSObject pending = ParkingHub.consumeDecision(getContext());
        call.resolve(pending == null ? new JSObject() : pending);
    }

    @PluginMethod
    public void ackDecision(PluginCall call) {
        ParkingHub.ack(getContext(), call.getString("id"));
        call.resolve();
    }

    @PluginMethod
    public void getPermissionStatus(PluginCall call) {
        call.resolve(statusObject());
    }

    @PluginMethod
    public void requestOne(PluginCall call) {
        String id = call.getString("id", "");
        if ("battery".equals(id)) {
            requestBatteryExemption(call);
            return;
        }
        String alias = aliasFor(id);
        if (alias == null) {
            openAppSettings(call);
            return;
        }
        markAsked(id);
        requestPermissionForAlias(alias, call, "afterOne");
    }

    @PermissionCallback
    private void afterOne(PluginCall call) {
        call.resolve(statusObject());
    }

    @PluginMethod
    public void getRecentStop(PluginCall call) {
        JSObject stop = ParkingHub.recentStop(getContext());
        call.resolve(stop == null ? new JSObject() : stop);
    }

    @PluginMethod
    public void getLaunchParking(PluginCall call) {
        JSObject launch = ParkingHub.consumeLaunch(getContext());
        call.resolve(launch == null ? new JSObject() : launch);
    }

    @PluginMethod
    public void openPopupSettings(PluginCall call) {
        ParkingLocationService.ensureAlertChannel(getContext());
        Intent intent = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS);
        intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
        intent.putExtra(Settings.EXTRA_CHANNEL_ID, ParkingLocationService.CHANNEL_ALERT);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            if (getActivity() != null) getActivity().startActivity(intent);
            else getContext().startActivity(intent);
        } catch (Exception err) {
            openAppSettings(call);
            return;
        }
        call.resolve(statusObject());
    }

    @PluginMethod
    public void openFullScreenSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 34) {
            Intent intent = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (getActivity() != null) getActivity().startActivity(intent);
            else getContext().startActivity(intent);
        }
        call.resolve(statusObject());
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (getActivity() != null) getActivity().startActivity(intent);
        else getContext().startActivity(intent);
        call.resolve(statusObject());
    }

    @PluginMethod
    public void cancelReminder(PluginCall call) {
        ParkingHub.dismissPin(getContext());
        call.resolve();
    }

    private JSObject statusObject() {
        JSObject ret = new JSObject();
        boolean location = isGranted(Manifest.permission.ACCESS_FINE_LOCATION)
            || isGranted(Manifest.permission.ACCESS_COARSE_LOCATION);
        boolean background = Build.VERSION.SDK_INT < 29 || isGranted(Manifest.permission.ACCESS_BACKGROUND_LOCATION);
        boolean activity = Build.VERSION.SDK_INT < 29 || isGranted(Manifest.permission.ACTIVITY_RECOGNITION);
        boolean notifications = Build.VERSION.SDK_INT < 33 || isGranted(Manifest.permission.POST_NOTIFICATIONS);
        boolean popup = ParkingLocationService.headsUpEnabled(getContext());
        boolean fullscreen = ParkingLocationService.canUseFullScreen(getContext());
        PowerManager power = (PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
        boolean battery = power != null && power.isIgnoringBatteryOptimizations(getContext().getPackageName());
        ret.put("location", location);
        ret.put("background", background);
        ret.put("activity", activity);
        ret.put("notifications", notifications);
        ret.put("popup", popup);
        ret.put("fullscreen", fullscreen);
        ret.put("battery", battery);
        ret.put("locationBlocked", !location && isBlocked(Manifest.permission.ACCESS_FINE_LOCATION));
        ret.put("backgroundBlocked", !background && Build.VERSION.SDK_INT >= 29 && isBlocked(Manifest.permission.ACCESS_BACKGROUND_LOCATION));
        ret.put("activityBlocked", !activity && Build.VERSION.SDK_INT >= 29 && isBlocked(Manifest.permission.ACTIVITY_RECOGNITION));
        ret.put("notificationsBlocked", !notifications && Build.VERSION.SDK_INT >= 33 && isBlocked(Manifest.permission.POST_NOTIFICATIONS));
        return ret;
    }

    private boolean isGranted(String permission) {
        return ContextCompat.checkSelfPermission(getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isBlocked(String permission) {
        if (getActivity() == null) return false;
        boolean rationale = ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), permission);
        boolean asked = getContext()
            .getSharedPreferences("parking_monitor", android.content.Context.MODE_PRIVATE)
            .getBoolean("asked_" + permission, false);
        return asked && !rationale;
    }

    private void markAsked(String id) {
        android.content.SharedPreferences.Editor editor = getContext()
            .getSharedPreferences("parking_monitor", android.content.Context.MODE_PRIVATE)
            .edit();
        if ("location".equals(id)) {
            editor.putBoolean("asked_" + Manifest.permission.ACCESS_FINE_LOCATION, true);
        } else if ("background".equals(id)) {
            editor.putBoolean("asked_" + Manifest.permission.ACCESS_BACKGROUND_LOCATION, true);
        } else if ("activity".equals(id)) {
            editor.putBoolean("asked_" + Manifest.permission.ACTIVITY_RECOGNITION, true);
        } else if ("notifications".equals(id)) {
            editor.putBoolean("asked_" + Manifest.permission.POST_NOTIFICATIONS, true);
        }
        editor.apply();
    }

    private String aliasFor(String id) {
        if ("location".equals(id)) return "location";
        if ("background".equals(id)) return "background";
        if ("activity".equals(id)) return "activity";
        if ("notifications".equals(id)) return "notifications";
        return null;
    }
}
