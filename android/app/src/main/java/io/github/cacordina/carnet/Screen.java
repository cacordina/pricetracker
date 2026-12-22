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

    /** Écran tourné ou plié. */
    void resize(int width, int height) {
        if (display == null) return;
        ImageReader old = reader;
        reader = createReader(width, height);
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

    /** L'écran en JPEG base64, la bulle (`hide`, en fractions de l'écran) masquée : elle montre elle-même une carte. null : pas encore d'image. */
    String jpeg(RectF hide) {
        if (latest == null) return null;
        int w = reader.getWidth(), h = reader.getHeight();
        Bitmap out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        canvas.drawBitmap(latest, 0, 0, null);
        Paint grey = new Paint();
        grey.setColor(Color.GRAY);
        canvas.drawRect(hide.left * w, hide.top * h, hide.right * w, hide.bottom * h, grey);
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
