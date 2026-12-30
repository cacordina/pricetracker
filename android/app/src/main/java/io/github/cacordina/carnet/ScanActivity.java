package io.github.cacordina.carnet;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.SurfaceTexture;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.provider.Settings;
import android.util.Size;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.TextureView;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Le scanner, avec la caméra de l'application (Lens) : ouvert par l'onglet Scanner du site. En haut l'aperçu ; en dessous la page
 * #/natif du site, qui demande les images, reconnaît la carte et l'affiche (voir site/views/natif.js).
 */
public class ScanActivity extends Activity implements TextureView.SurfaceTextureListener {
    private static final String READY_TITLE = "carnet-scan-pret"; // voir site/views/natif.js
    private static final int CAMERA = 1;

    private final Handler main = new Handler(Looper.getMainLooper());
    private HandlerThread thread;
    private Handler handler;
    private Lens lens;
    private TextureView view;
    private Guide guide;
    private TextView zoom, torch;
    private WebView web;
    private WebMessagePort port;
    private Size size; // de l'image de la caméra, dans le sens du capteur
    private int sensor;
    private boolean resumed, asked;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        thread = new HandlerThread("camera");
        thread.start();
        handler = new Handler(thread.getLooper());
        lens = new Lens(this, handler, (size, sensor, hasTorch, zoomTo) -> main.post(() -> opened(size, sensor, hasTorch, zoomTo)));

        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER_HORIZONTAL);
        layout.setBackgroundColor(LiveService.BACKGROUND);
        layout.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        FrameLayout box = new CardBox(this);
        view = new TextureView(this);
        view.setSurfaceTextureListener(this);
        box.addView(view);
        guide = new Guide(this);
        box.addView(guide);
        box.addView(chip(getString(R.string.scan_close), v -> finish()), corner(Gravity.TOP | Gravity.START));
        zoom = chip("", v -> { boolean on = !zoom.isSelected(); light(zoom, on); handler.post(() -> lens.setZoom(on)); });
        torch = chip(getString(R.string.scan_torch), v -> { boolean on = !torch.isSelected(); light(torch, on); handler.post(() -> lens.setTorch(on)); });
        light(zoom, true);
        zoom.setVisibility(View.GONE);
        torch.setVisibility(View.GONE);
        box.addView(zoom, corner(Gravity.BOTTOM | Gravity.START));
        box.addView(torch, corner(Gravity.BOTTOM | Gravity.END));
        layout.addView(box);

        web = Site.create(this);
        web.setBackgroundColor(LiveService.BACKGROUND);
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onReceivedTitle(WebView page, String title) { if (READY_TITLE.equals(title)) connect(); }
        });
        layout.addView(web, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(layout);
        web.loadUrl(Site.URL + "#/natif");
    }

    // ---------- Caméra ----------

    private boolean allowed() { return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED; }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (!allowed() && !asked) { asked = true; requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA); }
        start();
    }

    @Override
    protected void onPause() {
        resumed = false;
        handler.post(lens::stop);
        super.onPause();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        start();
    }

    private void start() {
        SurfaceTexture texture = view.getSurfaceTexture();
        if (!resumed || texture == null || !allowed()) return;
        handler.post(() -> lens.start(texture));
    }

    private void opened(Size size, int sensor, boolean hasTorch, float zoomTo) {
        this.size = size;
        this.sensor = sensor;
        torch.setVisibility(hasTorch ? View.VISIBLE : View.GONE);
        light(torch, false); // caméra rouverte : la lampe est éteinte
        zoom.setVisibility(zoomTo > 0 ? View.VISIBLE : View.GONE);
        zoom.setText(getString(R.string.scan_zoom, String.valueOf(Math.round(zoomTo * 10) / 10f).replace(".0", "").replace('.', ',')));
        fit();
    }

    /** L'aperçu remplit le cadre sans être déformé, comme l'image analysée (Frame), écran tourné ou non. */
    private void fit() {
        int w = view.getWidth(), h = view.getHeight();
        if (size == null || w == 0 || h == 0) return;
        int turned = getDisplay().getRotation() * 90;
        handler.post(() -> lens.setTurned(turned));
        // sans réglage, Android étire l'image, droite pour un téléphone tenu droit, à la taille de la vue
        boolean side = sensor % 180 != 0;
        float imageW = side ? size.getHeight() : size.getWidth(), imageH = side ? size.getWidth() : size.getHeight();
        Matrix matrix = new Matrix();
        matrix.setScale(imageW / w, imageH / h, w / 2f, h / 2f);
        matrix.postRotate(-turned, w / 2f, h / 2f);
        float scale = turned % 180 == 0 ? Math.max(w / imageW, h / imageH) : Math.max(w / imageH, h / imageW);
        matrix.postScale(scale, scale, w / 2f, h / 2f);
        view.setTransform(matrix);
    }

    @Override
    public void onSurfaceTextureAvailable(SurfaceTexture texture, int width, int height) { start(); fit(); }

    @Override
    public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int width, int height) { fit(); }

    @Override
    public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) {
        if (!handler.post(() -> { lens.stop(); texture.release(); })) texture.release(); // la caméra d'abord ; écran déjà fermé : c'est fait
        return false;
    }

    @Override
    public void onSurfaceTextureUpdated(SurfaceTexture texture) {}

    // ---------- Échanges avec la page ----------

    private void connect() {
        if (port != null) port.close();
        WebMessagePort[] ports = web.createWebMessageChannel();
        port = ports[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort from, WebMessage message) {
                try { receive(from, new JSONObject(message.getData())); } catch (JSONException e) { /* message inconnu : ignoré */ }
            }
        }, main);
        web.postWebMessage(new WebMessage("carnet", new WebMessagePort[] {ports[1]}), Uri.parse(Site.ORIGIN));
    }

    private void receive(WebMessagePort from, JSONObject message) throws JSONException {
        switch (message.getString("t")) {
            case "frame":
                int n = message.getInt("n"), width = message.getInt("w");
                handler.post(() -> lens.next(width, jpeg -> main.post(() -> answer(from, n, jpeg))));
                break;
            case "hit":
                guide.setFound(message.getBoolean("on"));
                if (message.getBoolean("on")) guide.performHapticFeedback(HapticFeedbackConstants.CONFIRM);
                break;
            case "open":
                startActivity(new Intent(this, MainActivity.class).putExtra(MainActivity.EXTRA_CARD, message.getLong("id")));
                finish();
                break;
            case "page":
                startActivity(new Intent(this, MainActivity.class).putExtra(MainActivity.EXTRA_PAGE, message.getString("page")));
                finish();
                break;
            case "settings":
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
                break;
            default:
        }
    }

    private void answer(WebMessagePort to, int n, String jpeg) {
        if (to != port) return; // page rechargée ou écran quitté entre-temps
        try {
            to.postMessage(new WebMessage(new JSONObject().put("t", "frame").put("n", n)
                    .put("jpeg", jpeg == null ? JSONObject.NULL : jpeg).put("refused", !allowed()).toString()));
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    @Override
    protected void onDestroy() {
        if (port != null) port.close();
        port = null;
        web.destroy();
        thread.quitSafely(); // après la fermeture de la caméra, déjà demandée
        super.onDestroy();
    }

    // ---------- Affichage ----------

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private TextView chip(String text, View.OnClickListener action) {
        TextView chip = new TextView(this);
        chip.setText(text);
        chip.setTextSize(14);
        chip.setGravity(Gravity.CENTER);
        chip.setMinHeight(dp(44));
        chip.setPadding(dp(14), 0, dp(14), 0);
        chip.setOnClickListener(action);
        light(chip, false);
        return chip;
    }

    private void light(TextView chip, boolean on) {
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(22));
        shape.setColor(on ? Guide.GOLD : Color.argb(0xD9, 0x0F, 0x12, 0x26));
        chip.setBackground(shape);
        chip.setTextColor(on ? Color.rgb(0x1A, 0x14, 0x02) : Color.WHITE);
        chip.setSelected(on);
    }

    private FrameLayout.LayoutParams corner(int gravity) {
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, gravity);
        at.setMargins(dp(8), dp(8), dp(8), dp(8));
        return at;
    }

    /** Aux proportions d'une carte, sur un peu plus de la moitié de l'écran. */
    private static final class CardBox extends FrameLayout {
        CardBox(Context context) { super(context); }

        @Override
        protected void onMeasure(int width, int height) {
            int h = Math.min(Math.round(MeasureSpec.getSize(height) * 0.54f), Math.round(MeasureSpec.getSize(width) / Frame.CARD_RATIO));
            super.onMeasure(MeasureSpec.makeMeasureSpec(Math.round(h * Frame.CARD_RATIO), MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY));
        }
    }

    /** Cadre où placer la carte (le même que GUIDE, site/lib/scan.js) : doré, vert quand elle est reconnue. */
    private static final class Guide extends View {
        static final int GOLD = Color.rgb(0xF2, 0xC1, 0x4E);
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private boolean found;

        Guide(Context context) {
            super(context);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(3 * getResources().getDisplayMetrics().density);
        }

        void setFound(boolean on) { found = on; invalidate(); }

        @Override
        protected void onDraw(Canvas canvas) {
            paint.setColor(found ? Color.rgb(0x3E, 0xCF, 0x8E) : GOLD);
            float w = getWidth(), h = getHeight(), round = w * 0.03f;
            canvas.drawRoundRect(w * 0.1f, h * 0.1f, w * 0.9f, h * 0.9f, round, round, paint);
        }
    }
}
