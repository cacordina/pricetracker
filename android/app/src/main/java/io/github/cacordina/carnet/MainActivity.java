package io.github.cacordina.carnet;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Insets;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.Toast;

/** Le site, avec un bouton qui lance la bulle : autorisation d'affichage par-dessus, puis lecture de l'écran. */
public class MainActivity extends Activity {
    static final String EXTRA_CARD = "card";
    private static final int CAPTURE = 1;

    private WebView web;
    private Button button;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        button = new Button(this);
        button.setOnClickListener(view -> {
            if (LiveService.running) { stopService(new Intent(this, LiveService.class)); button.setText(R.string.start); } else start();
        });
        layout.addView(button, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        web = Site.create(this);
        layout.addView(web, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(layout);
        web.loadUrl(address(getIntent(), "#/accueil"));
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 0);
    }

    /** Fiche demandée depuis la bulle, sinon `fallback`. */
    private static String address(Intent intent, String fallback) {
        long card = intent.getLongExtra(EXTRA_CARD, 0);
        return Site.URL + (card > 0 ? "#/carte/" + card : fallback);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.getLongExtra(EXTRA_CARD, 0) > 0) web.loadUrl(address(intent, ""));
    }

    @Override
    protected void onResume() {
        super.onResume();
        button.setText(LiveService.running ? R.string.stop : R.string.start);
    }

    private void start() {
        if (!Settings.canDrawOverlays(this)) {
            new AlertDialog.Builder(this)
                    .setTitle(R.string.overlay_title)
                    .setMessage(R.string.overlay_help)
                    .setPositiveButton(R.string.overlay_open, (dialog, which) ->
                            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()))))
                    .setNeutralButton(R.string.app_settings, (dialog, which) ->
                            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))))
                    .setNegativeButton(android.R.string.cancel, null)
                    .show();
            return;
        }
        MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
        // Tout l'écran, et non une seule application : le cadre est posé en coordonnées de l'écran.
        startActivityForResult(Build.VERSION.SDK_INT >= 34
                ? manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
                : manager.createScreenCaptureIntent(), CAPTURE);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != CAPTURE) return;
        if (result != RESULT_OK || data == null) { Toast.makeText(this, R.string.refused, Toast.LENGTH_LONG).show(); return; }
        startForegroundService(new Intent(this, LiveService.class).putExtra(LiveService.EXTRA_RESULT, data));
        button.setText(R.string.stop);
        Toast.makeText(this, R.string.open_whatnot, Toast.LENGTH_LONG).show();
        moveTaskToBack(true);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }
}
