package com.parkinghelper.app;

import android.content.Context;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

/** On-device trace only. Nothing here is uploaded. */
public final class ParkingLog {
    private static final String FILE = "parking-trace.log";
    private static final long MAX_BYTES = 200_000L;

    private ParkingLog() {}

    static void event(Context context, String kind, String detail) {
        String line = System.currentTimeMillis() + "\t" + kind + "\t" + (detail == null ? "" : detail) + "\n";
        Log.i("ParkingTrace", line.trim());
        try {
            File file = new File(context.getApplicationContext().getFilesDir(), FILE);
            if (file.exists() && file.length() > MAX_BYTES) {
                File older = new File(file.getParentFile(), "parking-trace-old.log");
                if (older.exists() && !older.delete()) Log.w("ParkingTrace", "old trace kept");
                if (!file.renameTo(older)) Log.w("ParkingTrace", "trace rotate skipped");
                file = new File(context.getApplicationContext().getFilesDir(), FILE);
            }
            try (FileOutputStream out = new FileOutputStream(file, true)) {
                out.write(line.getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception err) {
            Log.w("ParkingTrace", "write failed");
        }
    }
}
