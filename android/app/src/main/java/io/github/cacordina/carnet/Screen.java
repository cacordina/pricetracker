package io.github.cacordina.carnet;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RectF;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.os.Handler;
import android.util.Base64;

import java.io.ByteArrayOutputStream;

/** L'écran, réduit, gardé en mémoire : seule la dernière image existe. Sur un seul fil. */
final class Screen {
    private static final int SHORT_SIDE = 720;

    private final Handler handler;
    private final int dpi;
    private ImageReader reader;
    private VirtualDisplay display;
    private Bitmap latest;

    Screen(MediaProjection projection, int width, int height, int dpi, Handler handler) {
        this.handler = handler;
        this.dpi = dpi;
        reader = createReader(width, height);
        display = projection.createVirtualDisplay("carnet", reader.getWidth(), reader.getHeight(), dpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, handler);
    }

    private ImageReader createReader(int width, int height) {
        float k = Math.min(1f, SHORT_SIDE / (float) Math.min(width, height));
        ImageReader r = ImageReader.newInstance(Math.round(width * k), Math.round(height * k), PixelFormat.RGBA_8888, 2);
        r.setOnImageAvailableListener(this::read, handler);
        return r;
    }

    /** Écran tourné ou plié, ou taille de l'application partagée. */
    void resize(int width, int height) {
        if (display == null || width <= 0 || height <= 0) return;
        ImageReader old = reader;
        ImageReader next = createReader(width, height);
        if (next.getWidth() == old.getWidth() && next.getHeight() == old.getHeight()) { next.close(); return; }
        reader = next;
        display.resize(reader.getWidth(), reader.getHeight(), dpi);
        display.setSurface(reader.getSurface());
        old.close();
        latest = null;
    }

    private void read(ImageReader source) {
        if (source != reader) return;
        try (Image image = source.acquireLatestImage()) {
            if (image == null) return;
            Image.Plane plane = image.getPlanes()[0];
            int stride = plane.getRowStride() / plane.getPixelStride(); // lignes parfois plus longues que l'image
            if (latest == null || latest.getWidth() != stride || latest.getHeight() != image.getHeight()) {
                latest = Bitmap.createBitmap(stride, image.getHeight(), Bitmap.Config.ARGB_8888);
            }
            latest.copyPixelsFromBuffer(plane.getBuffer());
        }
    }

    /**
     * La bulle est-elle sur l'image ? Oui quand tout l'écran est partagé, non quand c'est une seule application : Android ne
     * le dit pas, on cherche donc la couleur de son bord gauche, le long de la poignée.
     */
    private boolean showsBubble(RectF hide, int w, int h) {
        int x = Math.round((hide.left + (hide.right - hide.left) * 0.015f) * w);
        for (float at : new float[] {0.35f, 0.5f, 0.65f}) {
            int y = Math.round((hide.top + (hide.bottom - hide.top) * at) * h);
            if (x < 0 || y < 0 || x >= w || y >= h) return true; // en partie hors de l'écran : dans le doute, masquée
            int seen = latest.getPixel(x, y), own = LiveService.BACKGROUND;
            if (Math.abs(Color.red(seen) - Color.red(own)) > 24 || Math.abs(Color.green(seen) - Color.green(own)) > 24
                    || Math.abs(Color.blue(seen) - Color.blue(own)) > 24) return false;
        }
        return true;
    }

    /** L'image en JPEG base64, la bulle (`hide`, en fractions de l'écran) masquée si on l'y voit : elle montre elle-même une carte. null : pas encore d'image. */
    String jpeg(RectF hide) {
        if (latest == null) return null;
        int w = reader.getWidth(), h = reader.getHeight();
        Bitmap out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        canvas.drawBitmap(latest, 0, 0, null);
        Paint grey = new Paint();
        grey.setColor(Color.GRAY);
        if (showsBubble(hide, w, h)) canvas.drawRect(hide.left * w, hide.top * h, hide.right * w, hide.bottom * h, grey);
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        out.compress(Bitmap.CompressFormat.JPEG, 90, bytes);
        out.recycle();
        return Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
    }

    void close() {
        if (display != null) display.release();
        display = null;
        reader.close();
        latest = null;
    }
}
