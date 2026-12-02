package com.parkinghelper.app;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(ParkingMonitorPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
