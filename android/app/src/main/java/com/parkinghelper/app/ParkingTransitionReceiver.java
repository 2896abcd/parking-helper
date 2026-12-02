package com.parkinghelper.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class ParkingTransitionReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        ParkingHub.onTransition(context, intent);
    }
}
