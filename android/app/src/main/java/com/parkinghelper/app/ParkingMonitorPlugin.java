package com.parkinghelper.app;

import android.Manifest;
import android.os.Build;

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
        ParkingHub.restore(getContext());
        if (!ParkingHub.hasActivityPermission(getContext())) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("message", "activity recognition not granted");
            call.resolve(ret);
            return;
        }
        ParkingHub.registerTransitions(getContext())
            .addOnSuccessListener(unused -> call.resolve())
            .addOnFailureListener(err -> {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("message", err.getMessage());
                call.resolve(ret);
            });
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
}
