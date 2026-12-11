package com.parkinghelper.app;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(ParkingMonitorPlugin.class);
        super.onCreate(savedInstanceState);
        ParkingHub.rememberLaunch(this, getIntent());
    }

    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        ParkingHub.rememberLaunch(this, intent);
    }
}
