package io.github.cacordina.carnet;

import android.content.Context;
import android.net.Uri;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Log;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;

/**
 * Les calculs de la reconnaissance (détecteur de cartes et modèle), faits par l'application plutôt que par la page : une page n'a
 * droit qu'à un cœur par réseau. Le site envoie l'image préparée et reçoit la sortie du réseau (site/lib/native.js) ; tout le
 * reste (comparaison au catalogue, règles) est inchangé. À la moindre panne, la page refait ses calculs elle-même.
 *
 * Messages, par un port envoyé au seul site : une ligne, puis des octets en base64.
 *   « n load nom adresse »                                 → « n ok »
 *   « n run nom d1,d2,d3,d4 bas,… pas,… » + octets         → « n ok ms dense » + réels, ou « n ok ms sparse canaux cases » + (case, canaux réels)…
 *   (entrée : un octet par valeur, valeur = bas + octet × pas, propre à chacun des d1 × d2 plans)
 *   « n error message » en cas de panne
 */
final class Brain {
    private static final String TAG = "Carnet";
    private static final int THREADS = Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors() - 2));

    /** Un réseau chargé, et son fil : ses calculs se suivent. Partagé par la bulle, le site et le scanner. */
    private static final class Network {
        final ExecutorService line = Executors.newSingleThreadExecutor();
        String url; // adresse du fichier chargé, qui change avec son contenu
        OrtSession session;
    }
    private static final Map<String, Network> NETWORKS = new HashMap<>();
    static {
        NETWORKS.put("detector.onnx", new Network());
        NETWORKS.put("matcher-int8.onnx", new Network());
    }

    private final Context context;
    private final List<WebMessagePort> ports = new ArrayList<>(); // fil principal seulement

    Brain(Context context) { this.context = context.getApplicationContext(); }

    /** Page affichée : un port, envoyé à ce site seulement. */
    void connect(WebView web) {
        WebMessagePort[] pair = web.createWebMessageChannel();
        ports.add(pair[0]);
        pair[0].setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort from, WebMessage message) { receive(from, message.getData()); }
        });
        web.postWebMessage(new WebMessage("carnet-calculs", new WebMessagePort[] {pair[1]}), Uri.parse(Site.ORIGIN));
    }

    /** Page quittée ou rechargée : ses demandes n'attendent plus rien. */
    void disconnect() {
        for (WebMessagePort port : ports) port.close();
        ports.clear();
    }

    private void receive(WebMessagePort from, String text) {
        int end = text.indexOf('\n');
        String[] words = (end < 0 ? text : text.substring(0, end)).split(" ");
        Network network = words.length > 3 ? NETWORKS.get(words[2]) : null;
        if (network == null) { answer(from, words[0] + " error demande inconnue"); return; }
        network.line.execute(() -> {
            String reply;
            try {
                if ("load".equals(words[1])) {
                    load(network, words[2], words[3]);
                    reply = words[0] + " ok";
                } else {
                    reply = words[0] + " ok " + run(network, words, Base64.decode(text.substring(end + 1), Base64.DEFAULT));
                }
            } catch (Exception | LinkageError | OutOfMemoryError e) {
                Log.w(TAG, "Calculs : " + e);
                reply = words[0] + " error " + String.valueOf(e.getMessage()).replace('\n', ' ');
            }
            answer(from, reply);
        });
    }

    private void answer(WebMessagePort to, String text) {
        context.getMainExecutor().execute(() -> {
            if (!ports.contains(to)) return; // page quittée entre-temps
            try { to.postMessage(new WebMessage(text)); } catch (IllegalStateException e) { /* port fermé par la page */ }
        });
    }

    // ---------- Sur le fil du réseau ----------

    private void load(Network network, String name, String url) throws IOException, OrtException {
        if (url.equals(network.url)) return;
        if (!Site.isSite(Uri.parse(url))) throw new IOException("adresse refusée");
        File file = download(name, url);
        try (OrtSession.SessionOptions options = new OrtSession.SessionOptions()) {
            options.setIntraOpNumThreads(THREADS);
            options.addConfigEntry("session.intra_op.allow_spinning", "0"); // entre deux calculs, les cœurs se reposent
            OrtSession fresh;
            try {
                fresh = OrtEnvironment.getEnvironment().createSession(file.getPath(), options);
            } catch (OrtException e) {
                file.delete(); // fichier abîmé : retéléchargé la prochaine fois
                throw e;
            }
            if (network.session != null) network.session.close();
            network.session = fresh;
            network.url = url;
        }
        Log.i(TAG, "Calculs : " + name + " prêt, " + THREADS + " cœurs");
    }

    /** Le fichier du réseau, gardé dans l'application ; les versions précédentes sont effacées. */
    private File download(String name, String url) throws IOException {
        File folder = new File(context.getNoBackupFilesDir(), "reseaux");
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("dossier impossible à créer");
        String version = Integer.toHexString(url.hashCode()) + "-";
        File file = new File(folder, version + name);
        if (file.isFile()) return file;
        File part = new File(folder, "part-" + name);
        HttpURLConnection http = (HttpURLConnection) new URL(url).openConnection();
        try {
            http.setConnectTimeout(15000);
            http.setReadTimeout(30000);
            http.setInstanceFollowRedirects(false);
            if (http.getResponseCode() != 200) throw new IOException("HTTP " + http.getResponseCode());
            try (InputStream in = http.getInputStream(); OutputStream out = new FileOutputStream(part)) { in.transferTo(out); }
        } finally { http.disconnect(); }
        File[] old = folder.listFiles((dir, other) -> other.endsWith("-" + name) && !other.equals(part.getName()));
        if (old != null) for (File stale : old) stale.delete();
        if (!part.renameTo(file)) throw new IOException("fichier non enregistré");
        return file;
    }

    private static String run(Network network, String[] words, byte[] bytes) throws OrtException {
        if (network.session == null) throw new IllegalStateException("réseau pas chargé");
        long start = SystemClock.elapsedRealtime();
        String[] sizes = words[3].split(","), lows = words[4].split(","), steps = words[5].split(",");
        long[] dims = new long[4];
        for (int i = 0; i < 4; i++) dims[i] = Long.parseLong(sizes[i]);
        int planes = (int) (dims[0] * dims[1]), plane = (int) (dims[2] * dims[3]);
        if (bytes.length != planes * plane) throw new IllegalArgumentException("image incomplète");
        FloatBuffer input = ByteBuffer.allocateDirect(4 * bytes.length).order(ByteOrder.nativeOrder()).asFloatBuffer();
        float[] row = new float[plane];
        for (int p = 0, o = 0; p < planes; p++) {
            float low = Float.parseFloat(lows[p]), step = Float.parseFloat(steps[p]);
            for (int i = 0; i < plane; i++, o++) row[i] = low + (bytes[o] & 0xFF) * step;
            input.put(row);
        }
        input.rewind();
        OrtSession session = network.session;
        try (OnnxTensor tensor = OnnxTensor.createTensor(OrtEnvironment.getEnvironment(), input, dims);
             OrtSession.Result result = session.run(Collections.singletonMap(session.getInputNames().iterator().next(), tensor))) {
            OnnxTensor output = (OnnxTensor) result.get(0);
            FloatBuffer values = output.getFloatBuffer();
            long[] shape = output.getInfo().getShape();
            String head, body;
            if (shape.length == 4) { // carte de scores (détecteur) : seules les cases où il voit quelque chose
                int channels = (int) shape[1], cells = (int) (shape[2] * shape[3]);
                body = sparse(values, channels, cells);
                head = "sparse " + channels + " " + cells;
            } else {
                ByteBuffer out = ByteBuffer.allocate(4 * values.remaining()).order(ByteOrder.LITTLE_ENDIAN);
                out.asFloatBuffer().put(values);
                body = encode(out.array(), out.capacity());
                head = "dense";
            }
            return (SystemClock.elapsedRealtime() - start) + " " + head + "\n" + body;
        }
    }

    private static final float SEEN = 0.05f; // sous les seuils de decodeCards (site/lib/detect.js), qui ignore ces cases
    private static final int CENTRE = 0, CORNER = 12; // canaux des scores : centre d'une carte, coin

    private static String sparse(FloatBuffer values, int channels, int cells) {
        float[] all = new float[channels * cells];
        values.get(all);
        int count = 0;
        for (int i = 0; i < cells; i++) if (all[CENTRE * cells + i] > SEEN || all[CORNER * cells + i] > SEEN) count++;
        ByteBuffer out = ByteBuffer.allocate(4 * count * (channels + 1)).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < cells; i++) {
            if (!(all[CENTRE * cells + i] > SEEN || all[CORNER * cells + i] > SEEN)) continue;
            out.putInt(i);
            for (int c = 0; c < channels; c++) out.putFloat(all[c * cells + i]);
        }
        return encode(out.array(), out.position());
    }

    private static String encode(byte[] bytes, int length) {
        return new String(Base64.encode(bytes, 0, length, Base64.NO_WRAP), StandardCharsets.US_ASCII);
    }
}
