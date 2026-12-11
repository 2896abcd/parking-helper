package com.parkinghelper.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** System alarm for the three-minute parking reminder. Survives process death. */
public class ParkingAlarmReceiver extends BroadcastReceiver {
    static final String ACTION = "com.parkinghelper.app.PARK_REMIND";
    static final String EXTRA_SINCE = "pendingSince";

    @Override
    public void onReceive(Context context, Intent intent) {
        long since = intent == null ? 0L : intent.getLongExtra(EXTRA_SINCE, 0L);
        ParkingHub.onAlarm(context, since);
    }
}
