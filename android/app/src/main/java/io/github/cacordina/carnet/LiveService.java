package io.github.cacordina.carnet;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.hardware.display.DisplayManager;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * La bulle : lit l'écran tant qu'elle est ouverte et en donne la partie du cadre à la page #/bulle du site, qui reconnaît la
 * carte et l'affiche. L'application ne touche jamais à Whatnot et n'envoie l'image nulle part.
 */
public class LiveService extends Service {
    static final String EXTRA_RESULT = "result";
    private static final String ACTION_STOP = "stop";
    private static final String CHANNEL = "bulle";
    private static final String READY_TITLE = "carnet-bulle-prete"; // voir site/views/bubble.js

    static volatile boolean running;

    private final Handler main = new Handler(Looper.getMainLooper());
    private HandlerThread thread;
    private Handler capture;
    private MediaProjection projection;
    private Screen screen; // sur le fil `capture`
    private WindowManager windows;
    private Context context;
    private SharedPreferences prefs;
    private final Frame frame = new Frame();
    private volatile boolean adjusting;
    private WindowManager.LayoutParams bubbleParams;
    private View bubble;
    private View adjuster;
    private WebView web;
    private WebMessagePort port;

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) { stopSelf(); return START_NOT_STICKY; }
        if (projection != null) return START_NOT_STICKY;
        startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        Intent result = intent.getParcelableExtra(EXTRA_RESULT);
        projection = result == null ? null : getSystemService(MediaProjectionManager.class).getMediaProjection(android.app.Activity.RESULT_OK, result);
        if (projection == null) { stopSelf(); return START_NOT_STICKY; }
        running = true;

        Display display = getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY);
        context = createDisplayContext(display).createWindowContext(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, null);
        windows = context.getSystemService(WindowManager.class);
        prefs = getSharedPreferences("bulle", MODE_PRIVATE);
        frame.x = prefs.getFloat("x", frame.x);
        frame.y = prefs.getFloat("y", frame.y);
        frame.w = prefs.getFloat("w", frame.w);

        thread = new HandlerThread("capture");
        thread.start();
        capture = new Handler(thread.getLooper());
        // Partage arrêté par Android (écran verrouillé, bouton « Arrêter » de la barre d'état) : la bulle se ferme.
        projection.registerCallback(new MediaProjection.Callback() {
            @Override
            public void onStop() { stopSelf(); }
        }, main);
        Rect size = windows.getMaximumWindowMetrics().getBounds();
        int dpi = getResources().getConfiguration().densityDpi;
        capture.post(() -> screen = new Screen(projection, size.width(), size.height(), dpi, capture));

        showBubble();
        if (!prefs.contains("w")) adjust(); // premier usage : le cadre d'abord
        return START_NOT_STICKY;
    }

    private Notification notification() {
        getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(CHANNEL, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 0, new Intent(this, LiveService.class).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_menu_view)
                .setContentTitle(getString(R.string.channel))
                .setContentText(getString(R.string.reading))
                .setContentIntent(open)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(null, getString(R.string.stop), stop).build())
                .build();
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private static WindowManager.LayoutParams overlay(int width, int height, int flags) {
        WindowManager.LayoutParams p = new WindowManager.LayoutParams(width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | flags, PixelFormat.TRANSLUCENT);
        p.gravity = Gravity.TOP | Gravity.START;
        return p;
    }

    // ---------- Bulle ----------

    private void showBubble() {
        LinearLayout row = new LinearLayout(context);
        row.setOrientation(LinearLayout.HORIZONTAL);
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(Color.rgb(0x18, 0x1C, 0x3A));
        shape.setCornerRadius(dp(12));
        shape.setStroke(dp(1), Color.rgb(0xF2, 0xC1, 0x4E));
        row.setBackground(shape);
        row.setClipToOutline(true);

        LinearLayout tools = new LinearLayout(context);
        tools.setOrientation(LinearLayout.VERTICAL);
        TextView handle = tool("⠿", null);
        handle.setOnTouchListener(new Drag());
        tools.addView(handle, new LinearLayout.LayoutParams(dp(40), 0, 1));
        tools.addView(tool("⛶", view -> adjust(), R.string.adjust), new LinearLayout.LayoutParams(dp(40), 0, 1));
        tools.addView(tool("✕", view -> stopSelf(), R.string.close), new LinearLayout.LayoutParams(dp(40), 0, 1));
        row.addView(tools, new LinearLayout.LayoutParams(dp(40), LinearLayout.LayoutParams.MATCH_PARENT));

        web = Site.create(context);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onReceivedTitle(WebView view, String title) { if (READY_TITLE.equals(title)) connect(); }
        });
        row.addView(web, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1));

        bubbleParams = overlay(dp(280), dp(116), 0);
        bubbleParams.x = prefs.getInt("bx", dp(8));
        bubbleParams.y = prefs.getInt("by", dp(56));
        bubble = row;
        windows.addView(bubble, bubbleParams);
        web.loadUrl(Site.URL + "#/bulle");
    }

    private TextView tool(String text, View.OnClickListener action) {
        TextView view = new TextView(context);
        view.setText(text);
        view.setTextSize(18);
        view.setTextColor(Color.WHITE);
        view.setGravity(Gravity.CENTER);
        if (action != null) view.setOnClickListener(action);
        return view;
    }

    private TextView tool(String text, View.OnClickListener action, int label) {
        TextView view = tool(text, action);
        view.setContentDescription(getString(label));
        return view;
    }

    private final class Drag implements View.OnTouchListener {
        private float startX, startY;

        @SuppressLint("ClickableViewAccessibility")
        @Override
        public boolean onTouch(View view, MotionEvent event) {
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    startX = bubbleParams.x - event.getRawX();
                    startY = bubbleParams.y - event.getRawY();
                    break;
                case MotionEvent.ACTION_MOVE:
                    bubbleParams.x = Math.round(startX + event.getRawX());
                    bubbleParams.y = Math.round(startY + event.getRawY());
                    windows.updateViewLayout(bubble, bubbleParams);
                    break;
                case MotionEvent.ACTION_UP:
                    prefs.edit().putInt("bx", bubbleParams.x).putInt("by", bubbleParams.y).apply();
                    break;
                default:
            }
            return true;
        }
    }

    // ---------- Cadre ----------

    private void adjust() {
        if (adjuster != null) return;
        adjusting = true;
        FrameLayout layer = new FrameLayout(context);
        layer.addView(new FrameView(context, frame));
        LinearLayout panel = new LinearLayout(context);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(16), dp(10), dp(16), dp(10));
        panel.setBackgroundColor(0xE60F1226);
        TextView help = new TextView(context);
        help.setText(R.string.frame_help);
        help.setTextColor(Color.WHITE);
        panel.addView(help);
        Button done = new Button(context);
        done.setText(R.string.done);
        done.setOnClickListener(view -> closeAdjuster());
        panel.addView(done);
        FrameLayout.LayoutParams bottom = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
        bottom.bottomMargin = dp(48);
        layer.addView(panel, bottom);
        // Exactement tout l'écran, barres et encoche comprises : mêmes coordonnées que l'image lue.
        WindowManager.LayoutParams p = overlay(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS);
        p.setFitInsetsTypes(0);
        p.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        adjuster = layer;
        windows.addView(adjuster, p);
    }

    private void closeAdjuster() {
        if (adjuster == null) return;
        windows.removeView(adjuster);
        adjuster = null;
        prefs.edit().putFloat("x", frame.x).putFloat("y", frame.y).putFloat("w", frame.w).apply();
        main.postDelayed(() -> adjusting = adjuster != null, 500); // le temps que l'écran lu ne montre plus le cadre
    }

    // ---------- Échanges avec la page ----------

    /** La page est prête : un port, envoyé à ce site seulement. */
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
        if ("open".equals(message.getString("t"))) {
            startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(MainActivity.EXTRA_CARD, message.getLong("id")));
            return;
        }
        if (!"frame".equals(message.getString("t"))) return;
        float margin = (float) Math.max(1, Math.min(2, message.getDouble("margin")));
        int width = Math.max(64, Math.min(1024, message.getInt("width")));
        capture.post(() -> {
            String jpeg = adjusting || screen == null ? null : screen.crop(frame, margin, width);
            main.post(() -> {
                if (from != port) return; // page rechargée ou bulle fermée entre-temps
                try {
                    from.postMessage(new WebMessage(new JSONObject().put("t", "frame").put("jpeg", jpeg == null ? JSONObject.NULL : jpeg).toString()));
                } catch (JSONException e) { throw new IllegalStateException(e); }
            });
        });
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        if (capture == null) return;
        Rect size = windows.getMaximumWindowMetrics().getBounds();
        capture.post(() -> { if (screen != null) screen.resize(size.width(), size.height()); });
    }

    @Override
    public void onDestroy() {
        running = false;
        if (adjuster != null) windows.removeView(adjuster);
        if (bubble != null) windows.removeView(bubble);
        if (port != null) port.close();
        port = null;
        if (web != null) web.destroy();
        if (capture != null) {
            capture.post(() -> { if (screen != null) screen.close(); screen = null; });
            thread.quitSafely();
        }
        if (projection != null) projection.stop();
        super.onDestroy();
    }
}
