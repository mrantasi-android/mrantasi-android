const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '..');
const APP_DIR = path.join(ROOT, 'android', 'app');
const MAIN_DIR = path.join(APP_DIR, 'src', 'main');
const PKG_NAME = 'id.go.bantulkab.bpbd.mrantasi';
const JAVA_DIR = path.join(MAIN_DIR, 'java', ...PKG_NAME.split('.'));

function copyGoogleServices() {
  const candidates = [
    path.join(ROOT, 'android-config', 'google-services.json'),
    path.join(ROOT, 'google-services.json')
  ];
  const src = candidates.find((p) => fs.existsSync(p));
  const dest = path.join(APP_DIR, 'google-services.json');
  if (src) {
    fs.copyFileSync(src, dest);
    console.log('[NATIVE OK] google-services.json disalin ke android/app/google-services.json');
  } else {
    console.warn('[NATIVE WARN] android-config/google-services.json belum ditemukan.');
  }
}

function patchAppBuildGradle() {
  const gradlePath = path.join(APP_DIR, 'build.gradle');
  if (!fs.existsSync(gradlePath)) return;
  let gradle = fs.readFileSync(gradlePath, 'utf8');
  let changed = false;

  const extraDeps = [
    { check: 'androidx.biometric:biometric', line: '    implementation "androidx.biometric:biometric:1.1.0"' },
    { check: 'com.google.firebase:firebase-messaging', line: '    implementation "com.google.firebase:firebase-messaging:23.3.1"' }
  ];

  for (const dep of extraDeps) {
    if (!gradle.includes(dep.check)) {
      if (gradle.includes("implementation project(':capacitor-android')")) {
        gradle = gradle.replace(
          "implementation project(':capacitor-android')",
          "implementation project(':capacitor-android')\n" + dep.line
        );
      } else {
        gradle = gradle.replace(/dependencies\s*\{/, 'dependencies {\n' + dep.line);
      }
      changed = true;
      console.log('[NATIVE OK] Dependensi ' + dep.check + ' ditambahkan ke android/app/build.gradle');
    }
  }

  if (changed) {
    fs.writeFileSync(gradlePath, gradle, 'utf8');
  }
}

function patchAndroidManifest() {
  const manifestPath = path.join(MAIN_DIR, 'AndroidManifest.xml');
  let xml = fs.readFileSync(manifestPath, 'utf8');

  if (!xml.includes('xmlns:tools=')) {
    xml = xml.replace('<manifest ', '<manifest xmlns:tools="http://schemas.android.com/tools" ');
  }

  const perms = [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.ACCESS_FINE_LOCATION',
    'android.permission.ACCESS_COARSE_LOCATION',
    'android.permission.ACCESS_BACKGROUND_LOCATION',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_LOCATION',
    'android.permission.WAKE_LOCK',
    'android.permission.CAMERA',
    'android.permission.RECORD_AUDIO',
    'android.permission.MODIFY_AUDIO_SETTINGS',
    'android.permission.VIBRATE',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
    'android.permission.USE_BIOMETRIC',
    'android.permission.USE_FINGERPRINT'
  ];

  let injectPerms = '';
  for (const perm of perms) {
    if (!xml.includes(perm)) {
      injectPerms += `    <uses-permission android:name="${perm}" />\n`;
    }
  }
  if (injectPerms) {
    xml = xml.replace('<application', injectPerms + '\n    <application');
  }

  if (!xml.includes('<queries>')) {
    const queries = [
      '    <queries>',
      '        <intent><action android:name="android.intent.action.TTS_SERVICE" /></intent>',
      '        <intent><action android:name="android.intent.action.DIAL" /><data android:scheme="tel" /></intent>',
      '        <intent><action android:name="android.intent.action.VIEW" /><data android:scheme="https" /></intent>',
      '    </queries>',
      ''
    ].join('\n');
    xml = xml.replace('<application', queries + '\n    <application');
  }

  // Pastikan default channel menggunakan mrantasi_darurat_v2
  xml = xml.replace(/android:value="mrantasi_darurat"/g, 'android:value="mrantasi_darurat_v2"');

  let appInject = '';
  if (!xml.includes('default_notification_channel_id')) {
    appInject += '        <meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="mrantasi_darurat_v2" />\n';
  }
  if (!xml.includes('MrantasiLocationService')) {
    appInject += '        <service android:name=".MrantasiLocationService" android:enabled="true" android:exported="false" android:stopWithTask="false" android:foregroundServiceType="location" />\n';
  }
  if (!xml.includes('MrantasiMessagingService')) {
    appInject +=
      '        <service android:name="com.capacitorjs.plugins.pushnotifications.MessagingService" tools:node="remove" />\n' +
      '        <service android:name=".MrantasiMessagingService" android:exported="false">\n' +
      '            <intent-filter android:priority="1000">\n' +
      '                <action android:name="com.google.firebase.MESSAGING_EVENT" />\n' +
      '            </intent-filter>\n' +
      '        </service>\n';
  }
  if (appInject) {
    xml = xml.replace('</application>', appInject + '    </application>');
  }
  if (!xml.includes('android.hardware.camera')) {
    xml = xml.replace(
      '<application',
      '    <uses-feature android:name="android.hardware.camera" android:required="false" />\n    <application'
    );
  }
  fs.writeFileSync(manifestPath, xml, 'utf8');
  console.log('[NATIVE OK] AndroidManifest.xml diperbarui (MrantasiMessagingService + Channel v2 + Location + Biometric)');
}

function writeMessagingServiceJava() {
  const code = `package ${PKG_NAME};

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

public class MrantasiMessagingService extends MessagingService {
    public static final String ALERT_CHANNEL_ID = "mrantasi_darurat_v2";
    public static final String PREFS_BADGE = "mrantasi_notif_badge_prefs";
    public static final String KEY_BADGE_COUNT = "unread_count";
    private static final long[] VIB_PATTERN = new long[]{0, 600, 250, 600, 250, 800};

    public static void ensureAlertChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel alertCh = new NotificationChannel(
            ALERT_CHANNEL_ID,
            "Peringatan Darurat & Penugasan MRANTASI",
            NotificationManager.IMPORTANCE_HIGH
        );
        alertCh.setDescription("Notifikasi darurat kebencanaan, Open Call, dan penugasan resmi BPBD Bantul");
        alertCh.enableLights(true);
        alertCh.setLightColor(Color.RED);
        alertCh.enableVibration(true);
        alertCh.setVibrationPattern(VIB_PATTERN);
        alertCh.setShowBadge(true);
        alertCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        alertCh.setBypassDnd(true);

        Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        AudioAttributes audioAttr = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        alertCh.setSound(soundUri, audioAttr);
        nm.createNotificationChannel(alertCh);
    }

    public static void playHardwareVibrationAndSound(Context ctx, boolean includeSound) {
        try {
            Vibrator vib = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) vib = vm.getDefaultVibrator();
            } else {
                vib = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (vib != null && vib.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vib.vibrate(VibrationEffect.createWaveform(VIB_PATTERN, -1));
                } else {
                    vib.vibrate(VIB_PATTERN, -1);
                }
            }
        } catch (Exception ignored) {}

        if (includeSound) {
            try {
                Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                if (soundUri != null) {
                    Ringtone rt = RingtoneManager.getRingtone(ctx, soundUri);
                    if (rt != null) rt.play();
                }
            } catch (Exception ignored) {}
        }
    }

    public static void resetBadgeCount(Context ctx) {
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_BADGE, Context.MODE_PRIVATE);
            prefs.edit().putInt(KEY_BADGE_COUNT, 0).apply();
        } catch (Exception ignored) {}
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        super.onMessageReceived(remoteMessage);

        Map<String, String> data = remoteMessage.getData();
        String title = data != null ? data.get("title") : null;
        String body = data != null ? data.get("body") : null;
        String targetTab = data != null ? data.get("target_tab") : "";

        if ((title == null || title.isEmpty()) && remoteMessage.getNotification() != null) {
            title = remoteMessage.getNotification().getTitle();
        }
        if ((body == null || body.isEmpty()) && remoteMessage.getNotification() != null) {
            body = remoteMessage.getNotification().getBody();
        }
        if (title == null || title.isEmpty()) title = "🚨 MRANTASI BPBD Bantul";
        if (body == null) body = "Ada laporan atau penugasan darurat baru.";

        showLockscreenNotification(title, body, targetTab);
    }

    @SuppressWarnings("deprecation")
    private void showLockscreenNotification(String title, String body, String targetTab) {
        ensureAlertChannel(this);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return;
            }
        }

        // Bangunkan layar lockscreen selama 4 detik agar notifikasi langsung terlihat
        PowerManager.WakeLock wl = null;
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) {
                wl = pm.newWakeLock(
                    PowerManager.FULL_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                    "mrantasi:alert_wakeup"
                );
                wl.acquire(4000L);
            }
        } catch (Exception ignored) {}

        SharedPreferences prefs = getSharedPreferences(PREFS_BADGE, Context.MODE_PRIVATE);
        int badgeCount = Math.min(99, prefs.getInt(KEY_BADGE_COUNT, 0) + 1);
        prefs.edit().putInt(KEY_BADGE_COUNT, badgeCount).apply();

        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        if (targetTab != null && !targetTab.isEmpty()) {
            launchIntent.putExtra("target_tab", targetTab);
        }

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        int notifId = (int) (System.currentTimeMillis() & 0x0FFFFFFF);
        PendingIntent pi = PendingIntent.getActivity(this, notifId, launchIntent, piFlags);

        Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
            .setSmallIcon(getApplicationInfo().icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setNumber(badgeCount)
            .setBadgeIconType(NotificationCompat.BADGE_ICON_SMALL)
            .setSound(soundUri)
            .setVibrate(VIB_PATTERN)
            .setLights(Color.RED, 800, 400)
            .setContentIntent(pi);

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(notifId, builder.build());
        }

        // Paksa getar hardware agar tetap terasa di lockscreen
        playHardwareVibrationAndSound(this, false);

        if (wl != null && wl.isHeld()) {
            try { wl.release(); } catch (Exception ignored) {}
        }
    }
}
`;
  fs.mkdirSync(JAVA_DIR, { recursive: true });
  fs.writeFileSync(path.join(JAVA_DIR, 'MrantasiMessagingService.java'), code, 'utf8');
  console.log('[NATIVE OK] MrantasiMessagingService.java dibuat (Lockscreen Wakeup + Suara + Getar + Badge)');
}

function writeLocationServiceJava() {
  const code = `package ${PKG_NAME};

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MrantasiLocationService extends Service {
    public static final String PREFS_NAME = "mrantasi_bg_loc_prefs";
    public static final String KEY_ACTIVE = "active";
    public static final String KEY_URL = "firebase_url";
    public static final String KEY_BASE_JSON = "base_json";
    public static final String KEY_TITLE = "notif_title";
    public static final String KEY_TEXT = "notif_text";
    public static final String ACTION_START = "id.go.bantulkab.bpbd.mrantasi.ACTION_START_LOC";
    public static final String ACTION_STOP = "id.go.bantulkab.bpbd.mrantasi.ACTION_STOP_LOC";
    public static final String CHANNEL_ID = "mrantasi_tracking";
    private static final int NOTIF_ID = 4102;

    private LocationManager locationManager;
    private LocationListener locationListener;
    private ExecutorService netExecutor;
    private Handler mainHandler;
    private volatile long lastSentMs = 0L;
    private volatile long lastGpsMs = 0L;
    private volatile double lastLat = 0.0;
    private volatile double lastLng = 0.0;
    private volatile String currentTitle = "MRANTASI Siaga Aktif";

    @Override
    public void onCreate() {
        super.onCreate();
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        netExecutor = Executors.newSingleThreadExecutor();
        mainHandler = new Handler(Looper.getMainLooper());
        ensureChannel();
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "Pelacakan GPS Siaga MRANTASI",
                    NotificationManager.IMPORTANCE_LOW
                );
                ch.setDescription("Menjaga posisi live petugas tetap terkirim saat layar mati");
                ch.setSound(null, null);
                ch.enableVibration(false);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
        }
    }

    private boolean hasLocationPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private Notification buildNotification(String title, String text) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getActivity(this, 0, launchIntent, flags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title != null && !title.isEmpty() ? title : "MRANTASI Siaga Aktif")
            .setContentText(text != null && !text.isEmpty() ? text : "Mencari sinyal GPS...")
            .setSmallIcon(getApplicationInfo().icon)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(pi)
            .build();
    }

    private void updateNotificationStatus(final String statusText) {
        if (mainHandler == null) return;
        mainHandler.post(() -> {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.notify(NOTIF_ID, buildNotification(currentTitle, statusText));
                }
            } catch (Exception ignored) {}
        });
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);

        if (ACTION_STOP.equals(action)) {
            String delUrl = prefs.getString(KEY_URL, "");
            prefs.edit().putBoolean(KEY_ACTIVE, false).remove(KEY_URL).remove(KEY_BASE_JSON).apply();
            stopLocationUpdates();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
            if (delUrl != null && delUrl.startsWith("https://")) {
                deleteFromFirebaseAndStop(delUrl);
            } else {
                stopSelf();
            }
            return START_NOT_STICKY;
        }

        if (!prefs.getBoolean(KEY_ACTIVE, false) || !hasLocationPermission()) {
            stopSelf();
            return START_NOT_STICKY;
        }

        currentTitle = prefs.getString(KEY_TITLE, "MRANTASI Siaga Aktif");
        String text = prefs.getString(KEY_TEXT, "Mencari sinyal GPS...");
        Notification notif = buildNotification(currentTitle, text);

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(NOTIF_ID, notif);
            }
        } catch (Exception e) {
            stopSelf();
            return START_NOT_STICKY;
        }

        startLocationUpdates();
        return START_STICKY;
    }

    private void startLocationUpdates() {
        if (locationManager == null || !hasLocationPermission()) return;
        stopLocationUpdates();
        updateNotificationStatus("Mencari kunci GPS live...");

        locationListener = new LocationListener() {
            @Override
            public void onLocationChanged(Location location) {
                handleLocation(location);
            }
            @Override
            public void onStatusChanged(String provider, int status, Bundle extras) {}
            @Override
            public void onProviderEnabled(String provider) {}
            @Override
            public void onProviderDisabled(String provider) {}
        };

        try {
            if (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                locationManager.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER, 2000L, 0f, locationListener, Looper.getMainLooper()
                );
                Location lastGps = locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                if (lastGps != null) handleLocation(lastGps);
            }
        } catch (Exception ignored) {}

        try {
            if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                locationManager.requestLocationUpdates(
                    LocationManager.NETWORK_PROVIDER, 4000L, 0f, locationListener, Looper.getMainLooper()
                );
                if (lastSentMs == 0L) {
                    Location lastNet = locationManager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
                    if (lastNet != null) handleLocation(lastNet);
                }
            }
        } catch (Exception ignored) {}

        try {
            if (locationManager.isProviderEnabled(LocationManager.PASSIVE_PROVIDER)) {
                locationManager.requestLocationUpdates(
                    LocationManager.PASSIVE_PROVIDER, 2000L, 0f, locationListener, Looper.getMainLooper()
                );
            }
        } catch (Exception ignored) {}
    }

    private void stopLocationUpdates() {
        if (locationManager != null && locationListener != null) {
            try {
                locationManager.removeUpdates(locationListener);
            } catch (Exception ignored) {}
        }
        locationListener = null;
    }

    private float distanceMeters(double lat1, double lng1, double lat2, double lng2) {
        if (lat1 == 0.0 || lng1 == 0.0) return 99999f;
        float[] res = new float[1];
        Location.distanceBetween(lat1, lng1, lat2, lng2, res);
        return res[0];
    }

    private void handleLocation(Location loc) {
        if (loc == null) return;
        double lat = loc.getLatitude();
        double lng = loc.getLongitude();
        float acc = loc.hasAccuracy() ? loc.getAccuracy() : 0f;

        if (lat < -9.0 || lat > -6.0 || lng < 109.0 || lng > 112.0) return;

        long now = System.currentTimeMillis();
        boolean isGps = LocationManager.GPS_PROVIDER.equals(loc.getProvider());
        if (isGps) {
            lastGpsMs = now;
        } else if ((now - lastGpsMs) < 12000L && acc > 45f) {
            return;
        }
        if (acc > 250f && lastSentMs > 0L && (now - lastSentMs) < 10000L) return;

        long elapsed = now - lastSentMs;
        float moved = distanceMeters(lastLat, lastLng, lat, lng);
        boolean shouldSend = (lastSentMs == 0L)
            || (moved >= 2f && elapsed >= 1800L)
            || (elapsed >= 8000L);

        if (!shouldSend) return;

        lastSentMs = now;
        lastLat = lat;
        lastLng = lng;
        pushToFirebaseAsync(lat, lng, Math.round(acc), now);
    }

    private void pushToFirebaseAsync(final double lat, final double lng, final int acc, final long nowTs) {
        if (netExecutor == null || netExecutor.isShutdown()) return;
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (!prefs.getBoolean(KEY_ACTIVE, false)) return;
        final String targetUrl = prefs.getString(KEY_URL, "");
        final String baseJsonStr = prefs.getString(KEY_BASE_JSON, "");
        if (targetUrl == null || !targetUrl.startsWith("https://") || baseJsonStr == null || baseJsonStr.isEmpty()) return;

        netExecutor.execute(() -> {
            PowerManager.WakeLock wl = null;
            HttpURLConnection conn = null;
            try {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mrantasi:loc_push");
                    wl.acquire(10000L);
                }

                JSONObject obj = new JSONObject(baseJsonStr);
                double roundedLat = Math.round(lat * 1000000.0) / 1000000.0;
                double roundedLng = Math.round(lng * 1000000.0) / 1000000.0;
                int safeAcc = Math.max(0, Math.min(5000, acc));
                SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
                sdf.setTimeZone(TimeZone.getTimeZone("UTC"));

                obj.put("lat", roundedLat);
                obj.put("lng", roundedLng);
                obj.put("accuracy", safeAcc);
                obj.put("loc_updated_at", sdf.format(new Date(nowTs)));
                obj.put("updated_ts", nowTs);

                byte[] payload = obj.toString().getBytes(StandardCharsets.UTF_8);
                URL url = new URL(targetUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("PUT");
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(10000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payload);
                }
                int code = conn.getResponseCode();
                String clockStr = new SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(new Date(nowTs));
                if (code >= 200 && code < 300) {
                    updateNotificationStatus("Live " + clockStr + " (±" + safeAcc + "m) • Terkirim");
                } else {
                    updateNotificationStatus("Gagal kirim GPS (Firebase HTTP " + code + ")");
                }
            } catch (Exception e) {
                updateNotificationStatus("Menunggu sinyal internet untuk kirim GPS...");
            } finally {
                if (conn != null) conn.disconnect();
                if (wl != null && wl.isHeld()) {
                    try { wl.release(); } catch (Exception ignored) {}
                }
            }
        });
    }

    private void deleteFromFirebaseAndStop(final String targetUrl) {
        if (netExecutor == null || netExecutor.isShutdown()) {
            stopSelf();
            return;
        }
        netExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(targetUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("DELETE");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                conn.getResponseCode();
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
                if (mainHandler != null) {
                    mainHandler.post(() -> stopSelf());
                } else {
                    stopSelf();
                }
            }
        });
    }

    @Override
    public void onDestroy() {
        stopLocationUpdates();
        if (netExecutor != null) netExecutor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
`;
  fs.mkdirSync(JAVA_DIR, { recursive: true });
  fs.writeFileSync(path.join(JAVA_DIR, 'MrantasiLocationService.java'), code, 'utf8');
  console.log('[NATIVE OK] MrantasiLocationService.java diperbarui');
}

function writeBgPluginJava() {
  const code = `package ${PKG_NAME};

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "MrantasiBg",
    permissions = {
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        ),
        @Permission(
            alias = "notifications",
            strings = {
                Manifest.permission.POST_NOTIFICATIONS
            }
        )
    }
)
public class MrantasiBgPlugin extends Plugin {

    private boolean hasFgLocation() {
        Context ctx = getContext();
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasBgLocation() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return hasFgLocation();
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isIgnoringBatteryOpt() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
    }

    @PluginMethod
    public void startTracking(PluginCall call) {
        if (!hasFgLocation()) {
            requestPermissionForAlias("location", call, "onLocationPermsResult");
            return;
        }
        launchTrackingService(call);
    }

    @PermissionCallback
    private void onLocationPermsResult(PluginCall call) {
        if (!hasFgLocation()) {
            call.reject("Izin lokasi diperlukan untuk live tracking Siaga.");
            return;
        }
        launchTrackingService(call);
    }

    private void launchTrackingService(PluginCall call) {
        String url = call.getString("url", "");
        String baseJson = call.getString("baseJson", "");
        String title = call.getString("title", "MRANTASI Siaga Aktif");
        String text = call.getString("text", "Mencari sinyal GPS...");

        if (url == null || !url.startsWith("https://") || baseJson == null || baseJson.isEmpty()) {
            call.reject("Parameter tracking tidak lengkap.");
            return;
        }

        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(MrantasiLocationService.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putBoolean(MrantasiLocationService.KEY_ACTIVE, true)
            .putString(MrantasiLocationService.KEY_URL, url)
            .putString(MrantasiLocationService.KEY_BASE_JSON, baseJson)
            .putString(MrantasiLocationService.KEY_TITLE, title)
            .putString(MrantasiLocationService.KEY_TEXT, text)
            .apply();

        Intent svcIntent = new Intent(ctx, MrantasiLocationService.class);
        svcIntent.setAction(MrantasiLocationService.ACTION_START);
        ContextCompat.startForegroundService(ctx, svcIntent);

        JSObject ret = new JSObject();
        ret.put("started", true);
        ret.put("hasBackgroundLocation", hasBgLocation());
        ret.put("ignoringBatteryOptimizations", isIgnoringBatteryOpt());
        call.resolve(ret);
    }

    @PluginMethod
    public void stopTracking(PluginCall call) {
        Context ctx = getContext();
        Intent svcIntent = new Intent(ctx, MrantasiLocationService.class);
        svcIntent.setAction(MrantasiLocationService.ACTION_STOP);
        try {
            ctx.startService(svcIntent);
        } catch (Exception e) {
            SharedPreferences prefs = ctx.getSharedPreferences(MrantasiLocationService.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putBoolean(MrantasiLocationService.KEY_ACTIVE, false).apply();
            ctx.stopService(svcIntent);
        }
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void triggerAlertFeedback(PluginCall call) {
        boolean sound = Boolean.TRUE.equals(call.getBoolean("sound", true));
        MrantasiMessagingService.playHardwareVibrationAndSound(getContext(), sound);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(MrantasiLocationService.PREFS_NAME, Context.MODE_PRIVATE);
        JSObject ret = new JSObject();
        ret.put("active", prefs.getBoolean(MrantasiLocationService.KEY_ACTIVE, false));
        ret.put("hasForegroundLocation", hasFgLocation());
        ret.put("hasBackgroundLocation", hasBgLocation());
        ret.put("ignoringBatteryOptimizations", isIgnoringBatteryOpt());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestIgnoreBatteryOptimization(PluginCall call) {
        JSObject ret = new JSObject();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !isIgnoringBatteryOpt()) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
                ret.put("opened", true);
            } catch (Exception e) {
                ret.put("opened", false);
            }
        } else {
            ret.put("opened", false);
            ret.put("alreadyIgnoring", true);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void openAppLocationSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Gagal membuka pengaturan aplikasi.");
        }
    }
}
`;
  fs.writeFileSync(path.join(JAVA_DIR, 'MrantasiBgPlugin.java'), code, 'utf8');
  console.log('[NATIVE OK] MrantasiBgPlugin.java dibuat (+ triggerAlertFeedback)');
}

function writeBioPluginJava() {
  const code = `package ${PKG_NAME};

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "MrantasiBio")
public class MrantasiBioPlugin extends Plugin {
    private static final String PREFS_NAME = "mrantasi_bio_vault_v1";
    private static final String KEY_ENC_DATA = "enc_cred";
    private static final String KEY_IV = "enc_iv";
    private static final String KEY_EMAIL = "saved_email";
    private static final String KEY_ALIAS = "mrantasi_bio_aes_key_v1";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final int ALLOWED_AUTH =
        BiometricManager.Authenticators.BIOMETRIC_STRONG |
        BiometricManager.Authenticators.BIOMETRIC_WEAK;

    private int checkBiometricCapability() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE;
        }
        return BiometricManager.from(getContext()).canAuthenticate(ALLOWED_AUTH);
    }

    private SecretKey getOrCreateSecretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        kg.init(spec);
        return kg.generateKey();
    }

    private void wipeVault() {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().clear().apply();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        int cap = checkBiometricCapability();
        boolean available = (cap == BiometricManager.BIOMETRIC_SUCCESS);
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String enc = prefs.getString(KEY_ENC_DATA, "");
        String iv = prefs.getString(KEY_IV, "");
        String email = prefs.getString(KEY_EMAIL, "");
        boolean enrolled = available && enc != null && !enc.isEmpty() && iv != null && !iv.isEmpty();

        JSObject ret = new JSObject();
        ret.put("available", available);
        ret.put("enrolled", enrolled);
        ret.put("savedEmail", enrolled ? email : "");
        ret.put("code", cap);
        call.resolve(ret);
    }

    @PluginMethod
    public void saveCredentials(PluginCall call) {
        if (checkBiometricCapability() != BiometricManager.BIOMETRIC_SUCCESS) {
            call.reject("Perangkat belum mengaktifkan sidik jari atau pengenalan wajah.");
            return;
        }
        String email = call.getString("email", "").trim();
        String password = call.getString("password", "");
        if (email.isEmpty() || password.isEmpty()) {
            call.reject("Email dan password wajib diisi.");
            return;
        }

        try {
            JSONObject payload = new JSONObject();
            payload.put("email", email);
            payload.put("password", password);
            byte[] plainBytes = payload.toString().getBytes(StandardCharsets.UTF_8);

            SecretKey key = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] cipherBytes = cipher.doFinal(plainBytes);

            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                .putString(KEY_ENC_DATA, Base64.encodeToString(cipherBytes, Base64.NO_WRAP))
                .putString(KEY_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
                .putString(KEY_EMAIL, email)
                .apply();

            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("email", email);
            call.resolve(ret);
        } catch (Exception e) {
            wipeVault();
            call.reject("Gagal menyimpan kunci biometrik: " + e.getMessage());
        }
    }

    @PluginMethod
    public void authenticateAndGetCredentials(PluginCall call) {
        if (checkBiometricCapability() != BiometricManager.BIOMETRIC_SUCCESS) {
            call.reject("Biometrik tidak tersedia pada perangkat ini.");
            return;
        }

        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        final String encStr = prefs.getString(KEY_ENC_DATA, "");
        final String ivStr = prefs.getString(KEY_IV, "");
        if (encStr == null || encStr.isEmpty() || ivStr == null || ivStr.isEmpty()) {
            call.reject("Belum ada akun biometrik tersimpan.");
            return;
        }

        final String title = call.getString("title", "Masuk ke MRANTASI");
        final String subtitle = call.getString("subtitle", "Gunakan sidik jari atau pengenalan wajah");
        final FragmentActivity activity = getActivity();
        if (activity == null) {
            call.reject("Aktivitas tidak tersedia.");
            return;
        }

        final AtomicBoolean settled = new AtomicBoolean(false);
        activity.runOnUiThread(() -> {
            try {
                Executor executor = ContextCompat.getMainExecutor(getContext());
                BiometricPrompt prompt = new BiometricPrompt(activity, executor, new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                        if (!settled.compareAndSet(false, true)) return;
                        try {
                            byte[] cipherBytes = Base64.decode(encStr, Base64.NO_WRAP);
                            byte[] iv = Base64.decode(ivStr, Base64.NO_WRAP);
                            SecretKey key = getOrCreateSecretKey();
                            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
                            byte[] plainBytes = cipher.doFinal(cipherBytes);
                            JSONObject obj = new JSONObject(new String(plainBytes, StandardCharsets.UTF_8));

                            JSObject ret = new JSObject();
                            ret.put("email", obj.optString("email", ""));
                            ret.put("password", obj.optString("password", ""));
                            call.resolve(ret);
                        } catch (Exception e) {
                            wipeVault();
                            call.reject("Data biometrik kedaluwarsa. Silakan masuk 1x dengan password.");
                        }
                    }

                    @Override
                    public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                        if (!settled.compareAndSet(false, true)) return;
                        if (errorCode == BiometricPrompt.ERROR_USER_CANCELED
                            || errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON
                            || errorCode == BiometricPrompt.ERROR_CANCELED) {
                            call.reject("CANCELLED");
                        } else {
                            call.reject(String.valueOf(errString));
                        }
                    }

                    @Override
                    public void onAuthenticationFailed() {}
                });

                BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setNegativeButtonText("Gunakan Password")
                    .setAllowedAuthenticators(ALLOWED_AUTH)
                    .build();

                prompt.authenticate(promptInfo);
            } catch (Exception e) {
                if (settled.compareAndSet(false, true)) {
                    call.reject("Gagal membuka dialog biometrik: " + e.getMessage());
                }
            }
        });
    }

    @PluginMethod
    public void clearCredentials(PluginCall call) {
        wipeVault();
        try {
            KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(KEY_ALIAS)) {
                ks.deleteEntry(KEY_ALIAS);
            }
        } catch (Exception ignored) {}
        JSObject ret = new JSObject();
        ret.put("cleared", true);
        call.resolve(ret);
    }
}
`;
  fs.writeFileSync(path.join(JAVA_DIR, 'MrantasiBioPlugin.java'), code, 'utf8');
  console.log('[NATIVE OK] MrantasiBioPlugin.java dibuat');
}

function writeMainActivityJava() {
  const code = `package ${PKG_NAME};

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MrantasiBgPlugin.class);
        registerPlugin(MrantasiBioPlugin.class);
        super.onCreate(savedInstanceState);
        createMrantasiNotificationChannels();
    }

    @Override
    public void onResume() {
        super.onResume();
        MrantasiMessagingService.resetBadgeCount(this);
    }

    private void createMrantasiNotificationChannels() {
        MrantasiMessagingService.ensureAlertChannel(this);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel trackCh = new NotificationChannel(
            MrantasiLocationService.CHANNEL_ID,
            "Pelacakan GPS Siaga MRANTASI",
            NotificationManager.IMPORTANCE_LOW
        );
        trackCh.setDescription("Status pelacakan posisi live petugas saat mode Siaga aktif");
        trackCh.setSound(null, null);
        trackCh.enableVibration(false);
        trackCh.setShowBadge(false);
        nm.createNotificationChannel(trackCh);
    }
}
`;
  fs.writeFileSync(path.join(JAVA_DIR, 'MainActivity.java'), code, 'utf8');
  console.log('[NATIVE OK] MainActivity.java diperbarui (Channel v2 + Auto Reset Badge)');
}

async function detectSplashHexColor(imgPath) {
  try {
    if (!fs.existsSync(imgPath)) return '#0B1426';
    const { data, info } = await sharp(imgPath)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels >= 4 && data[3] < 200) return '#0B1426';
    const toHex = (n) => n.toString(16).padStart(2, '0').toUpperCase();
    return `#${toHex(data[0])}${toHex(data[1])}${toHex(data[2])}`;
  } catch (e) {
    return '#0B1426';
  }
}

async function patchSplashScreenAntiStretch() {
  const RES_DIR = path.join(MAIN_DIR, 'res');
  const ASSETS_DIR = path.join(ROOT, 'assets');
  const splashSrc = path.join(ASSETS_DIR, 'splash.png');
  const logoSrc = path.join(ASSETS_DIR, 'logo.png');
  const fgSrc = path.join(ASSETS_DIR, 'icon-foreground.png');
  const iconOnlySrc = path.join(ASSETS_DIR, 'icon-only.png');

  const bgHex = await detectSplashHexColor(splashSrc);
  const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

  // 1. Simpan warna latar splash ke values/mrantasi_colors.xml
  const valuesDir = path.join(RES_DIR, 'values');
  fs.mkdirSync(valuesDir, { recursive: true });
  fs.writeFileSync(
    path.join(valuesDir, 'mrantasi_colors.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="mrantasi_splash_bg">${bgHex}</color>\n</resources>\n`,
    'utf8'
  );

  // 2. Buat gambar splash 1:1 per kepadatan layar (360dp x 360dp, gravity="center" anti-melar)
  const centerInput = fs.existsSync(splashSrc)
    ? splashSrc
    : (fs.existsSync(logoSrc) ? logoSrc : iconOnlySrc);

  if (centerInput && fs.existsSync(centerInput)) {
    const densities = [
      { folder: 'drawable-mdpi', px: 360 },
      { folder: 'drawable-hdpi', px: 540 },
      { folder: 'drawable-xhdpi', px: 720 },
      { folder: 'drawable-xxhdpi', px: 1080 },
      { folder: 'drawable-xxxhdpi', px: 1440 }
    ];
    for (const d of densities) {
      const dir = path.join(RES_DIR, d.folder);
      fs.mkdirSync(dir, { recursive: true });
      await sharp(centerInput)
        .resize(d.px, d.px, { fit: 'contain', background: TRANSPARENT })
        .png()
        .toFile(path.join(dir, 'mrantasi_splash_center.png'));
    }
  }

  // 3. Buat ikon khusus Android 12+ Splash API (1080x1080 proporsional dalam zona aman lingkaran)
  const nodpiDir = path.join(RES_DIR, 'drawable-nodpi');
  fs.mkdirSync(nodpiDir, { recursive: true });
  let v31Input = null;
  let innerSize = 560;

  if (fs.existsSync(logoSrc)) {
    v31Input = logoSrc;
    innerSize = 560;
  } else if (fs.existsSync(fgSrc)) {
    v31Input = fgSrc;
    innerSize = 860; // icon-foreground sudah memiliki padding bawaan
  } else if (fs.existsSync(iconOnlySrc)) {
    v31Input = iconOnlySrc;
    innerSize = 560;
  } else if (fs.existsSync(splashSrc)) {
    v31Input = splashSrc;
    innerSize = 960;
  }

  if (v31Input) {
    const innerBuf = await sharp(v31Input)
      .resize(innerSize, innerSize, { fit: 'contain', background: TRANSPARENT })
      .png()
      .toBuffer();
    await sharp({
      create: { width: 1080, height: 1080, channels: 4, background: TRANSPARENT }
    })
      .composite([{ input: innerBuf, gravity: 'center' }])
      .png()
      .toFile(path.join(nodpiDir, 'mrantasi_splash_icon_v31.png'));
  }

  // 4. Buat drawable/splash_launch_layer.xml (latar solid + bitmap 1:1 di tengah tanpa stretch)
  const drawableDir = path.join(RES_DIR, 'drawable');
  fs.mkdirSync(drawableDir, { recursive: true });
  fs.writeFileSync(
    path.join(drawableDir, 'splash_launch_layer.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:drawable="@color/mrantasi_splash_bg" />
    <item>
        <bitmap
            android:src="@drawable/mrantasi_splash_center"
            android:gravity="center" />
    </item>
</layer-list>
`,
    'utf8'
  );

  // 5. Ganti AppTheme.NoActionBarLaunch di values/styles.xml agar tidak memakai android:background="@drawable/splash"
  const styleFiles = [
    path.join(RES_DIR, 'values', 'styles.xml'),
    path.join(RES_DIR, 'values-night', 'styles.xml')
  ];
  const launchStyleReplacement = `<style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:windowBackground">@drawable/splash_launch_layer</item>
        <item name="windowSplashScreenBackground">@color/mrantasi_splash_bg</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/mrantasi_splash_icon_v31</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
    </style>`;

  for (const sf of styleFiles) {
    if (!fs.existsSync(sf)) continue;
    let xml = fs.readFileSync(sf, 'utf8');
    if (xml.includes('AppTheme.NoActionBarLaunch')) {
      xml = xml.replace(
        /<style\s+name="AppTheme\.NoActionBarLaunch"[^>]*>[\s\S]*?<\/style>/,
        launchStyleReplacement
      );
      fs.writeFileSync(sf, xml, 'utf8');
    }
  }

  console.log(`[NATIVE OK] Splash screen anti-oval terpasang (bg=${bgHex}, layer-list 1:1 + Android 12+ icon)`);
}

async function main() {
  copyGoogleServices();
  patchAppBuildGradle();
  patchAndroidManifest();
  writeMessagingServiceJava();
  writeLocationServiceJava();
  writeBgPluginJava();
  writeBioPluginJava();
  writeMainActivityJava();
  await patchSplashScreenAntiStretch();
}

main().catch((err) => {
  console.error('[NATIVE ERROR]', err);
  process.exit(1);
});
