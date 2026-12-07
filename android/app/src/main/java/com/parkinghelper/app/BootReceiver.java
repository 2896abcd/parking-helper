package com.parkinghelper.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** After reboot, start speed tracking again and re-register activity transitions. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())
            && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        if (ParkingHub.hasFineLocation(context)) ParkingLocationService.start(context);
        if (!ParkingHub.hasActivityPermission(context)) return;
        ParkingHub.registerTransitions(context);
    }
}
