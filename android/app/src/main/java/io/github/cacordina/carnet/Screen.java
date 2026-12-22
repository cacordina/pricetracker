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

/** L'écran, réduit, gardé en mémoire : seule la dernière image existe, et seule la partie du cadre en sort. Sur un seul fil. */
final class Screen {
    private static final int SHORT_SIDE = 720; // le cadre est analysé sur 460 px de large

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

    /** Le cadre élargi de `margin`, sur `width` pixels de large, en JPEG base64 ; noir hors de l'écran. null : pas encore d'image. */
    String crop(Frame frame, float margin, int width) {
        if (latest == null) return null;
        RectF r = frame.rect(reader.getWidth(), reader.getHeight());
        r.inset(-r.width() * (margin - 1) / 2, -r.height() * (margin - 1) / 2);
        float k = width / r.width();
        Bitmap out = Bitmap.createBitmap(width, Math.round(r.height() * k), Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        canvas.drawColor(Color.BLACK);
        canvas.scale(k, k);
        canvas.translate(-r.left, -r.top);
        canvas.clipRect(0, 0, reader.getWidth(), reader.getHeight());
        canvas.drawBitmap(latest, 0, 0, new Paint(Paint.FILTER_BITMAP_FLAG));
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        out.compress(Bitmap.CompressFormat.JPEG, 92, bytes);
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
