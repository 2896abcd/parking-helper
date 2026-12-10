package com.parkinghelper.app;

import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.widget.TextView;

import org.json.JSONObject;

/** Lock-screen question. Shown by a full-screen intent, not a floating overlay. */
public class ParkingAskActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        setContentView(R.layout.activity_parking_ask);
        TextView place = findViewById(R.id.ask_place);
        String raw = ParkingHub.prefs(this).getString("decision", "");
        String line = "剛停下的位置";
        try {
            JSONObject json = new JSONObject(raw == null ? "{}" : raw);
            if (json.has("lat") && json.has("lng")) {
                line = String.format(java.util.Locale.US, "%.5f, %.5f", json.getDouble("lat"), json.getDouble("lng"));
            }
        } catch (Exception ignored) {
            line = "剛停下的位置";
        }
        place.setText(line);
        ((android.widget.Button) findViewById(R.id.ask_no)).setText("不用");
        ((android.widget.Button) findViewById(R.id.ask_yes)).setText("記住");
        findViewById(R.id.ask_no).setOnClickListener(view -> {
            ParkingHub.dismissPin(this);
            ParkingLog.event(this, "reminder-dismissed", "fullscreen");
            finish();
        });
        findViewById(R.id.ask_yes).setOnClickListener(view -> {
            ParkingHub.confirmPin(this);
            ParkingLog.event(this, "reminder-accepted", "fullscreen");
            finish();
        });
    }
}
