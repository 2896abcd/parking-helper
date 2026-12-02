package com.parkinghelper.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class ParkingActionReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        if ("com.parkinghelper.app.PIN_YES".equals(intent.getAction())) {
            ParkingHub.confirmPin(context);
            return;
        }
        if ("com.parkinghelper.app.PIN_NO".equals(intent.getAction())) {
            ParkingHub.dismissPin(context);
        }
    }
}
