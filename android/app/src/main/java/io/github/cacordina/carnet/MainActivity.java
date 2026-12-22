package io.github.cacordina.carnet;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.drawable.GradientDrawable;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.Gravity;
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.Toast;

/** Le site, avec un bouton rond, au-dessus de son menu, qui lance la bulle : autorisation d'affichage par-dessus, puis lecture de l'écran. */
public class MainActivity extends Activity {
    static final String EXTRA_CARD = "card";
    private static final int CAPTURE = 1;

    private WebView web;
    private ImageButton button;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout layout = new FrameLayout(this);
        layout.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        web = Site.create(this);
        layout.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        button = new ImageButton(this);
        GradientDrawable round = new GradientDrawable();
        round.setShape(GradientDrawable.OVAL);
        round.setColor(Color.rgb(0xF2, 0xC1, 0x4E));
        button.setBackground(round);
        button.setElevation(dp(6));
        button.setOnClickListener(view -> {
            if (LiveService.running) { stopService(new Intent(this, LiveService.class)); showState(false); } else start();
        });
        FrameLayout.LayoutParams corner = new FrameLayout.LayoutParams(dp(48), dp(48), Gravity.BOTTOM | Gravity.END);
        corner.setMargins(0, 0, dp(12), dp(84)); // au-dessus du menu du site
        layout.addView(button, corner);
        setContentView(layout);
        web.loadUrl(address(getIntent(), "#/accueil"));
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 0);
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    /** Le bouton lance la bulle, ou l'arrête si elle est ouverte. */
    private void showState(boolean running) {
        button.setImageResource(running ? R.drawable.bubble_stop : R.drawable.bubble_start);
        button.setContentDescription(getString(running ? R.string.stop : R.string.start));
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
        showState(LiveService.running);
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
        // Tout l'écran d'office, sans avoir à choisir une application.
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
        showState(true);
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
