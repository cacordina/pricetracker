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
import android.graphics.Path;
import android.graphics.RectF;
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
 * Le scanner, avec la caméra de l'application (Lens) : ouvert par l'onglet Scanner du site. L'aperçu remplit l'écran ; par-dessus,
 * en bas, un panneau montre la page #/natif du site, qui demande les images, reconnaît les cartes et les affiche (voir
 * site/views/natif.js). Elle donne la hauteur du panneau, et le fait monter sur tout l'écran pour le récapitulatif.
 */
public class ScanActivity extends Activity implements TextureView.SurfaceTextureListener {
    private static final String READY_TITLE = "carnet-scan-pret"; // voir site/views/natif.js
    private static final int CAMERA = 1;
    private static final int ROUND = 16, GAP = 12; // panneau : coins, et marge au-dessus de la page, en dp

    private final Handler main = new Handler(Looper.getMainLooper());
    private HandlerThread thread;
    private Handler handler;
    private Lens lens;
    private TextureView view;
    private Guide guide;
    private FrameLayout over, panel; // ce qui est posé sur l'aperçu, entre les barres du téléphone ; panneau de la page
    private int low; // hauteur du panneau replié, sans la barre du bas ; 0 : pas encore donnée par la page
    private boolean full; // panneau sur tout l'écran
    private TextView zoom, torch;
    private WebView web;
    private WebMessagePort port;
    private Size size; // de l'image de la caméra, dans le sens du capteur
    private int sensor;
    private Insets bars = Insets.NONE;
    private boolean resumed, asked;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        thread = new HandlerThread("camera");
        thread.start();
        handler = new Handler(thread.getLooper());
        lens = new Lens(this, handler, (size, sensor, hasTorch, zoomTo) -> main.post(() -> opened(size, sensor, hasTorch, zoomTo)));

        FrameLayout layout = new FrameLayout(this);
        layout.setBackgroundColor(LiveService.BACKGROUND);
        view = new TextureView(this);
        view.setSurfaceTextureListener(this);
        layout.addView(view);
        guide = new Guide(this);
        layout.addView(guide);
        over = new FrameLayout(this);
        over.addView(chip(getString(R.string.scan_close), v -> finish()), corner(Gravity.START));
        zoom = chip("", v -> { boolean on = !zoom.isSelected(); light(zoom, on); handler.post(() -> lens.setZoom(on)); });
        torch = chip(getString(R.string.scan_torch), v -> { boolean on = !torch.isSelected(); light(torch, on); handler.post(() -> lens.setTorch(on)); });
        light(zoom, true);
        zoom.setVisibility(View.GONE);
        torch.setVisibility(View.GONE);
        LinearLayout tools = new LinearLayout(this);
        LinearLayout.LayoutParams apart = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        apart.setMarginEnd(dp(8));
        tools.addView(zoom, apart);
        tools.addView(torch);
        over.addView(tools, corner(Gravity.END));
        layout.addView(over);
        panel = new FrameLayout(this);
        GradientDrawable sheet = new GradientDrawable();
        sheet.setColor(LiveService.BACKGROUND);
        sheet.setCornerRadii(new float[] {dp(ROUND), dp(ROUND), dp(ROUND), dp(ROUND), 0, 0, 0, 0});
        panel.setBackground(sheet);
        layout.addView(panel, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, 0, Gravity.BOTTOM));
        layout.setOnApplyWindowInsetsListener((v, insets) -> {
            bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            over.setPadding(bars.left, bars.top, bars.right, 0);
            panel.setPadding(bars.left, dp(GAP), bars.right, bars.bottom);
            place();
            return WindowInsets.CONSUMED;
        });
        layout.addOnLayoutChangeListener((v, l, t, r, b, wasL, wasT, wasR, wasB) -> { if (b - t != wasB - wasT || r - l != wasR - wasL) main.post(this::place); });

        web = Site.create(this);
        web.setBackgroundColor(LiveService.BACKGROUND);
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onReceivedTitle(WebView page, String title) { if (READY_TITLE.equals(title)) connect(); }
        });
        panel.addView(web);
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

    /** Place le panneau. L'aperçu garde sa taille : le changer pendant que la caméra filme la dérangerait. */
    private void place() {
        int h = view.getHeight();
        if (h == 0) return;
        FrameLayout.LayoutParams at = (FrameLayout.LayoutParams) panel.getLayoutParams();
        int height = full ? h - bars.top : folded(h);
        if (at.height != height) { at.height = height; panel.setLayoutParams(at); }
        fit();
    }

    /** Hauteur du panneau replié, dans un écran haut de `h`. */
    private int folded(int h) {
        int wanted = low > 0 ? low + dp(GAP) : Math.round(h * 0.46f); // site gardé sur le téléphone d'avant cette version : la moitié de l'écran
        return Math.min(wanted, h * 6 / 10) + bars.bottom;
    }

    /**
     * L'aperçu remplit sans être déformé ce que le panneau replié laisse voir. Autour du cadre, un rectangle aux proportions d'une
     * carte est ce qui est analysé (Frame) ; le cadre y laisse une marge d'un dixième.
     */
    private void fit() {
        int w = view.getWidth(), h = view.getHeight();
        if (w == 0 || h == 0) return;
        float seen = Math.min(h, h - folded(h) + dp(ROUND)), top = bars.top + dp(8);
        float boxW = Math.min(w, Math.max(1, seen - dp(ROUND) - top) * Frame.CARD_RATIO), boxH = boxW / Frame.CARD_RATIO;
        float middle = (top + seen - dp(ROUND)) / 2;
        guide.setBox((w - boxW) / 2, middle - boxH / 2, boxW, boxH);
        if (size == null) return;
        int turned = getDisplay().getRotation() * 90;
        // sans réglage, Android étire l'image, droite pour un téléphone tenu droit, à la taille de la vue
        boolean side = sensor % 180 != 0, flat = turned % 180 != 0;
        float imageW = side ? size.getHeight() : size.getWidth(), imageH = side ? size.getWidth() : size.getHeight();
        float shownW = flat ? imageH : imageW, shownH = flat ? imageW : imageH; // telle qu'on la voit
        float scale = Math.max(w / shownW, seen / shownH);
        Matrix matrix = new Matrix();
        matrix.setScale(imageW / w, imageH / h, w / 2f, h / 2f);
        matrix.postRotate(-turned, w / 2f, h / 2f);
        matrix.postScale(scale, scale, w / 2f, h / 2f);
        matrix.postTranslate(0, (seen - h) / 2);
        view.setTransform(matrix);
        float share = boxW / scale / shownW, down = 0.5f + (middle - seen / 2) / scale / shownH;
        handler.post(() -> lens.setView(turned, share, down));
    }

    @Override
    public void onSurfaceTextureAvailable(SurfaceTexture texture, int width, int height) { start(); place(); }

    @Override
    public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int width, int height) { place(); }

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
            case "panel":
                full = message.getBoolean("full");
                low = dp((float) message.getDouble("h"));
                place();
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

    /** Retour : le récapitulatif se replie d'abord. */
    @Override
    public void onBackPressed() {
        if (!full) { super.onBackPressed(); return; }
        full = false;
        place();
        if (port != null) port.postMessage(new WebMessage("{\"t\":\"back\"}"));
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
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP | gravity);
        at.setMargins(dp(8), dp(8), dp(8), dp(8));
        return at;
    }

    /** Cadre où placer la carte (le même que GUIDE, site/lib/scan.js) : doré, vert quand elle est reconnue ; le tour est assombri. */
    private static final class Guide extends View {
        static final int GOLD = Color.rgb(0xF2, 0xC1, 0x4E);
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path around = new Path();
        private final RectF card = new RectF();
        private boolean found;

        Guide(Context context) {
            super(context);
            paint.setStrokeWidth(3 * getResources().getDisplayMetrics().density);
        }

        /** Le rectangle analysé, dans l'écran. */
        void setBox(float x, float y, float w, float h) {
            card.set(x + w * 0.1f, y + h * 0.1f, x + w * 0.9f, y + h * 0.9f);
            invalidate();
        }

        void setFound(boolean on) { found = on; invalidate(); }

        @Override
        protected void onDraw(Canvas canvas) {
            float round = card.width() * 0.04f;
            around.rewind(); // remet aussi le remplissage par défaut
            around.setFillType(Path.FillType.EVEN_ODD);
            around.addRect(0, 0, getWidth(), getHeight(), Path.Direction.CW);
            around.addRoundRect(card, round, round, Path.Direction.CW);
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(Color.argb(0x73, 0x0F, 0x12, 0x26));
            canvas.drawPath(around, paint);
            paint.setStyle(Paint.Style.STROKE);
            paint.setColor(found ? Color.rgb(0x3E, 0xCF, 0x8E) : GOLD);
            canvas.drawRoundRect(card, round, round, paint);
        }
    }
}
