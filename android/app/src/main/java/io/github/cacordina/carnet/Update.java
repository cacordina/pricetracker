package io.github.cacordina.carnet;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.SystemClock;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Mise à jour de l'application : compare avec la dernière Release du dépôt (« android-<numéro> », le numéro étant le versionCode),
 * la propose, et ouvre son téléchargement dans le navigateur. L'application ne l'installe pas elle-même : l'autorisation d'installer
 * des applications, avec la bulle et la lecture de l'écran, la fait sans doute passer pour dangereuse auprès de Google Play Protect.
 * Android refuse un fichier qui n'est pas signé par la même clé.
 */
final class Update {
    private static final String TAG = "android-";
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
                .setPositiveButton(R.string.update_download, (dialog, which) -> {
                    try { activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(apk))); } catch (ActivityNotFoundException e) {
                        Toast.makeText(activity, R.string.update_failed, Toast.LENGTH_LONG).show();
                    }
                })
                .setNegativeButton(R.string.update_later, null)
                .show();
    }
}
