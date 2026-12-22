package io.github.cacordina.carnet;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.os.SystemClock;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Mise à jour de l'application : compare avec la dernière Release du dépôt (« android-<numéro> », le numéro étant le versionCode),
 * la propose, et l'installe après accord. Android refuse un fichier qui n'est pas signé par la même clé.
 */
final class Update {
    private static final String TAG = "android-";
    private static final String ACTION = "io.github.cacordina.carnet.INSTALL";
    private static final long EVERY_MS = 6 * 60 * 60 * 1000;
    private static long checkedAt = -EVERY_MS;

    private Update() {}

    /** À l'ouverture de l'application, puis au plus toutes les six heures. Sans réseau : rien. */
    static void check(Activity activity) {
        long now = SystemClock.elapsedRealtime();
        if (now - checkedAt < EVERY_MS) return;
        checkedAt = now;
        new Thread(() -> {
            try {
                JSONObject release;
                try (InputStream in = open(BuildConfig.UPDATES)) { release = new JSONObject(new String(in.readAllBytes(), StandardCharsets.UTF_8)); }
                String tag = release.getString("tag_name");
                if (!tag.startsWith(TAG) || Integer.parseInt(tag.substring(TAG.length())) <= BuildConfig.VERSION_CODE) return;
                String apk = release.getJSONArray("assets").getJSONObject(0).getString("browser_download_url");
                activity.runOnUiThread(() -> offer(activity, apk));
            } catch (IOException | JSONException | NumberFormatException e) { Log.i("carnet", "Mise à jour non vérifiée : " + e); }
        }).start();
    }

    private static InputStream open(String url) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(10_000);
        connection.setReadTimeout(30_000);
        return connection.getInputStream();
    }

    private static void offer(Activity activity, String apk) {
        if (activity.isFinishing() || activity.isDestroyed()) return;
        new AlertDialog.Builder(activity)
                .setTitle(R.string.update_title)
                .setMessage(R.string.update_help)
                .setPositiveButton(R.string.update_install, (dialog, which) -> {
                    Toast.makeText(activity, R.string.update_loading, Toast.LENGTH_LONG).show();
                    Context app = activity.getApplicationContext();
                    new Thread(() -> {
                        try { install(app, apk); } catch (IOException e) {
                            Log.w("carnet", e);
                            activity.runOnUiThread(() -> Toast.makeText(app, R.string.update_failed, Toast.LENGTH_LONG).show());
                        }
                    }).start();
                })
                .setNegativeButton(R.string.update_later, null)
                .show();
    }

    private static void install(Context context, String apk) throws IOException {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(context.getPackageName());
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (InputStream in = open(apk); OutputStream out = session.openWrite("carnet-live", 0, -1)) {
                in.transferTo(out);
                session.fsync(out);
            } catch (IOException e) {
                session.abandon();
                throw e;
            }
            listen(context);
            Intent answer = new Intent(ACTION).setPackage(context.getPackageName());
            int mutable = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0; // Android y ajoute sa réponse
            session.commit(PendingIntent.getBroadcast(context, id, answer, PendingIntent.FLAG_UPDATE_CURRENT | mutable).getIntentSender());
        }
    }

    /** Réponse d'Android : d'abord la demande de confirmation à afficher, puis l'échec éventuel (en cas de succès, l'application est relancée). */
    private static void listen(Context context) {
        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context from, Intent intent) {
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    return;
                }
                context.unregisterReceiver(this);
                Log.i("carnet", "Installation : " + status + " " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                if (status != PackageInstaller.STATUS_SUCCESS && status != PackageInstaller.STATUS_FAILURE_ABORTED) {
                    Toast.makeText(context, R.string.update_failed, Toast.LENGTH_LONG).show();
                }
            }
        };
        if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, new IntentFilter(ACTION), Context.RECEIVER_NOT_EXPORTED);
        else context.registerReceiver(receiver, new IntentFilter(ACTION));
    }
}
