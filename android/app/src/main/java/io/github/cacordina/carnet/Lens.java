package io.github.cacordina.carnet;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.ImageFormat;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.OutputConfiguration;
import android.hardware.camera2.params.SessionConfiguration;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Log;
import android.util.Range;
import android.util.Size;
import android.view.Surface;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.List;
import java.util.function.Consumer;

/**
 * La caméra arrière, pilotée par l'application : aperçu dans `texture`, et images données une à une à qui les demande.
 * Coupée, prise par une autre application ou muette, elle est rouverte toute seule. Tout se passe sur le fil `handler`.
 */
final class Lens {
    private static final int SILENT_MS = 2500; // sans image depuis ce temps : rouverte
    private static final int SLOWEST_MS = 20000; // … l'attente double à chaque essai, jusqu'à ce temps
    private static final int ANSWER_MS = 1000; // demande sans image depuis ce temps : réponse vide
    private static final float ZOOM = 2f; // la carte remplit le cadre de plus loin, là où l'image reste nette

    /** Ce que l'écran doit savoir de la caméra ouverte. */
    interface Listener { void onOpen(Size size, int sensor, boolean torch, float zoom); }

    private static final class Ask {
        final int width;
        final Consumer<String> answer;
        final long at = SystemClock.elapsedRealtime();
        Ask(int width, Consumer<String> answer) { this.width = width; this.answer = answer; }
    }

    private final CameraManager manager;
    private final Handler handler;
    private final Listener listener;
    private final Frame frame = new Frame();
    private SurfaceTexture texture; // null : écran quitté
    private Surface preview;
    private ImageReader reader;
    private CameraDevice device;
    private CameraCaptureSession session;
    private CaptureRequest.Builder request;
    private Range<Float> zooms;
    private boolean zoom = true, torch;
    private int sensor, turned; // sens du capteur, et de l'écran
    private int round; // change à chaque ouverture ou fermeture : les réponses des précédentes sont ignorées
    private long since; // dernière image, ou début de l'ouverture
    private int wait = SILENT_MS;
    private Ask ask;

    Lens(Context context, Handler handler, Listener listener) {
        manager = context.getSystemService(CameraManager.class);
        this.handler = handler;
        this.listener = listener;
    }

    void start(SurfaceTexture target) {
        if (texture == target) return;
        if (texture != null) stop();
        texture = target;
        wait = SILENT_MS;
        open();
        handler.postDelayed(watch, 500);
    }

    void stop() {
        handler.removeCallbacks(watch);
        texture = null;
        close();
        answer(null);
    }

    /** Sens de l'écran, et partie de l'image à rendre (voir Frame). */
    void setView(int degrees, float share, float down) { turned = degrees; frame.share = share; frame.down = down; }

    private final Runnable watch = new Runnable() {
        @Override
        public void run() {
            long now = SystemClock.elapsedRealtime();
            if (ask != null && now - ask.at > ANSWER_MS) answer(null);
            if (now - since > wait) {
                Log.w("carnet", "Caméra sans image depuis " + (now - since) + " ms : rouverte");
                wait = Math.min(SLOWEST_MS, wait * 2);
                open();
            }
            handler.postDelayed(this, 500);
        }
    };

    @SuppressLint("MissingPermission") // demandée par ScanActivity ; retirée entre-temps : SecurityException
    private void open() {
        close();
        since = SystemClock.elapsedRealtime();
        int mine = round;
        try {
            String id = back();
            if (id == null) return;
            CameraCharacteristics about = manager.getCameraCharacteristics(id);
            Size size = size(about.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP));
            sensor = about.get(CameraCharacteristics.SENSOR_ORIENTATION);
            zooms = about.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE);
            boolean flash = Boolean.TRUE.equals(about.get(CameraCharacteristics.FLASH_INFO_AVAILABLE));
            int[] focus = about.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
            boolean follows = focus != null && Arrays.stream(focus).anyMatch(m -> m == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            texture.setDefaultBufferSize(size.getWidth(), size.getHeight());
            preview = new Surface(texture);
            reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 2);
            reader.setOnImageAvailableListener(this::read, handler);
            torch = false;
            listener.onOpen(size, sensor, flash, zooms != null && zooms.getUpper() >= 1.5f ? Math.min(ZOOM, zooms.getUpper()) : 0);
            manager.openCamera(id, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(CameraDevice camera) {
                    if (mine != round) { camera.close(); return; }
                    device = camera;
                    try { film(mine, follows); } catch (CameraAccessException | IllegalStateException | IllegalArgumentException e) { failed(e); }
                }

                @Override
                public void onDisconnected(CameraDevice camera) { lost(camera, "prise par une autre application"); }

                @Override
                public void onError(CameraDevice camera, int error) { lost(camera, "erreur " + error); }

                /** Fermée ; la surveillance la rouvre. */
                private void lost(CameraDevice camera, String why) {
                    Log.w("carnet", "Caméra perdue : " + why);
                    camera.close();
                    if (mine == round) close();
                }
            }, handler);
        } catch (CameraAccessException | SecurityException | IllegalStateException | IllegalArgumentException e) { failed(e); }
    }

    private void failed(Exception e) {
        Log.w("carnet", "Caméra non ouverte, nouvel essai", e);
        close();
    }

    private String back() throws CameraAccessException {
        String[] ids = manager.getCameraIdList();
        for (String id : ids) {
            Integer facing = manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
            if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) return id;
        }
        return ids.length > 0 ? ids[0] : null;
    }

    /** La plus grande taille, jusqu'à 1080p, que la caméra sait donner à la fois à l'aperçu et à l'analyse. */
    private static Size size(StreamConfigurationMap map) {
        List<Size> shown = Arrays.asList(map.getOutputSizes(SurfaceTexture.class));
        Size best = null;
        for (Size s : map.getOutputSizes(ImageFormat.YUV_420_888)) {
            if (s.getWidth() > 1920 || s.getHeight() > 1080 || !shown.contains(s)) continue;
            if (best == null || s.getWidth() * s.getHeight() > best.getWidth() * best.getHeight()) best = s;
        }
        return best == null ? new Size(640, 480) : best;
    }

    private void film(int mine, boolean follows) throws CameraAccessException {
        request = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
        request.addTarget(preview);
        request.addTarget(reader.getSurface());
        if (follows) request.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
        device.createCaptureSession(new SessionConfiguration(SessionConfiguration.SESSION_REGULAR,
                Arrays.asList(new OutputConfiguration(preview), new OutputConfiguration(reader.getSurface())), handler::post,
                new CameraCaptureSession.StateCallback() {
                    @Override
                    public void onConfigured(CameraCaptureSession made) {
                        if (mine != round) return;
                        session = made;
                        apply();
                    }

                    @Override
                    public void onConfigureFailed(CameraCaptureSession made) { if (mine == round) failed(new IllegalStateException("réglage refusé")); }
                }));
    }

    void setZoom(boolean on) { zoom = on; apply(); }

    void setTorch(boolean on) { torch = on; apply(); }

    private void apply() {
        if (session == null) return;
        if (zooms != null && zooms.getUpper() >= 1.5f) request.set(CaptureRequest.CONTROL_ZOOM_RATIO, zoom ? Math.min(ZOOM, zooms.getUpper()) : Math.max(1f, zooms.getLower()));
        request.set(CaptureRequest.FLASH_MODE, torch ? CaptureRequest.FLASH_MODE_TORCH : CaptureRequest.FLASH_MODE_OFF);
        try { session.setRepeatingRequest(request.build(), null, handler); } catch (CameraAccessException | IllegalStateException | IllegalArgumentException e) { failed(e); }
    }

    /** La prochaine image, droite, aux proportions d'une carte et d'au plus `width` de large, en JPEG base64 ; null si aucune n'arrive. */
    void next(int width, Consumer<String> answer) {
        answer(null);
        ask = new Ask(width, answer);
        if (texture == null) answer(null);
    }

    private void answer(String jpeg) {
        Ask done = ask;
        ask = null;
        if (done != null) done.answer.accept(jpeg);
    }

    private void read(ImageReader source) {
        if (source != reader) return;
        String jpeg;
        try (Image image = source.acquireLatestImage()) {
            if (image == null) return;
            since = SystemClock.elapsedRealtime();
            wait = SILENT_MS;
            if (ask == null) return;
            Image.Plane[] planes = image.getPlanes();
            frame.width = image.getWidth();
            frame.height = image.getHeight();
            frame.y = copy(planes[0].getBuffer(), frame.y);
            frame.u = copy(planes[1].getBuffer(), frame.u);
            frame.v = copy(planes[2].getBuffer(), frame.v);
            frame.yStride = planes[0].getRowStride();
            frame.uvStride = planes[1].getRowStride();
            frame.uvStep = planes[1].getPixelStride();
        }
        int rotation = (sensor - turned + 360) % 360;
        int[] size = frame.size(rotation, ask.width);
        Bitmap bitmap = Bitmap.createBitmap(frame.argb(rotation, ask.width), size[0], size[1], Bitmap.Config.ARGB_8888);
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.JPEG, 92, bytes);
        bitmap.recycle();
        jpeg = Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
        answer(jpeg);
    }

    private static byte[] copy(ByteBuffer from, byte[] kept) {
        byte[] to = kept.length == from.remaining() ? kept : new byte[from.remaining()];
        from.get(to);
        return to;
    }

    private void close() {
        round += 1;
        session = null;
        if (device != null) device.close();
        device = null;
        if (reader != null) reader.close();
        reader = null;
        if (preview != null) preview.release();
        preview = null;
    }
}
