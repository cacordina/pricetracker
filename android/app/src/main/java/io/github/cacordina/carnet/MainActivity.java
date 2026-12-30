package io.github.cacordina.carnet;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.drawable.GradientDrawable;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.util.Log;
import android.view.Gravity;
import android.view.WindowInsets;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.Toast;

import java.io.IOException;
import java.util.Arrays;

/** Le site, avec un bouton rond, au-dessus de son menu, qui lance la bulle : autorisation d'affichage par-dessus, puis lecture de l'écran. */
public class MainActivity extends Activity {
    static final String EXTRA_CARD = "card";
    static final String EXTRA_PAGE = "page";
    private static final int CAPTURE = 1;
    private static final int PHOTO = 2;
    private static final int CAMERA = 3;

    private WebView web;
    private ImageButton button;
    private PermissionRequest cameraAsked; // la page attend la réponse d'Android
    private ValueCallback<Uri[]> photoAsked; // la page attend une photo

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
        web.setWebChromeClient(new Scanner());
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

    /** Ce que le scanner du site demande : la caméra, et le choix d'une photo. */
    private final class Scanner extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            boolean camera = Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
            if (!camera || !Site.ORIGIN.equals(request.getOrigin().toString().replaceAll("/$", ""))) { request.deny(); return; }
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) { grantCamera(request); return; }
            if (cameraAsked != null) cameraAsked.deny();
            cameraAsked = request;
            requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA);
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) { if (request == cameraAsked) cameraAsked = null; }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (photoAsked != null) photoAsked.onReceiveValue(null);
            photoAsked = callback;
            try {
                startActivityForResult(params.createIntent(), PHOTO);
            } catch (ActivityNotFoundException e) {
                photoAsked = null;
                return false;
            }
            return true;
        }

        /** Avant la première image de la caméra : rien, au lieu de la grosse icône de lecture d'Android. */
        @Override
        public Bitmap getDefaultVideoPoster() { return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888); }
    }

    private static void grantCamera(PermissionRequest request) { request.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE}); }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != CAMERA || cameraAsked == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) grantCamera(cameraAsked); else cameraAsked.deny();
        cameraAsked = null;
    }

    /** Fiche ou page demandée depuis la bulle ou le scanner, sinon `fallback`. */
    private static String address(Intent intent, String fallback) {
        long card = intent.getLongExtra(EXTRA_CARD, 0);
        String page = intent.getStringExtra(EXTRA_PAGE);
        if (page != null && page.matches("[a-z]+(/[a-z]+)?")) return Site.URL + "#/" + page;
        return Site.URL + (card > 0 ? "#/carte/" + card : fallback);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.getLongExtra(EXTRA_CARD, 0) > 0 || intent.hasExtra(EXTRA_PAGE)) web.loadUrl(address(intent, ""));
    }

    @Override
    protected void onResume() {
        super.onResume();
        showState(LiveService.running);
        Update.check(this);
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
        // Depuis Android 14, l'utilisateur choisit : une seule application (Whatnot) ou tout l'écran.
        startActivityForResult(manager.createScreenCaptureIntent(), CAPTURE);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PHOTO) {
            Uri[] chosen = WebChromeClient.FileChooserParams.parseResult(result, data);
            ValueCallback<Uri[]> asked = photoAsked;
            photoAsked = null;
            if (asked == null) return;
            if (chosen == null || chosen.length == 0) { asked.onReceiveValue(null); return; }
            new Thread(() -> {
                Uri copy = null;
                try { copy = Photo.copy(this, chosen[0]); } catch (IOException | SecurityException e) { Log.w("carnet", "Photo illisible", e); }
                Uri[] answer = copy == null ? null : new Uri[] {copy};
                runOnUiThread(() -> {
                    asked.onReceiveValue(answer);
                    if (answer == null) Toast.makeText(this, R.string.photo_failed, Toast.LENGTH_LONG).show();
                });
            }).start();
            return;
        }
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
