package io.github.cacordina.carnet;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

/**
 * Photo choisie pour le scanner : copiée en JPEG dans le cache de l'application, puis donnée à la page. Lue directement dans
 * la galerie, la page échoue de temps en temps ; la copie est aussi lisible quand la photo est en HEIC.
 */
final class Photo {
    private static final int SIDE = 3000; // plus grand côté : assez pour lire le numéro de la carte

    private Photo() {}

    static Uri copy(Context context, Uri chosen) throws IOException {
        Bitmap bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.getContentResolver(), chosen), (decoder, info, source) -> {
            int width = info.getSize().getWidth(), height = info.getSize().getHeight();
            float k = Math.min(1f, SIDE / (float) Math.max(width, height));
            decoder.setTargetSize(Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k)));
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
        });
        File folder = new File(context.getCacheDir(), "photo");
        folder.mkdirs();
        File[] before = folder.listFiles();
        if (before != null) for (File old : before) old.delete(); // une seule photo gardée
        File file = File.createTempFile("carte", ".jpg", folder);
        try (OutputStream out = new FileOutputStream(file)) {
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 94, out)) throw new IOException("photo non enregistrée");
        }
        bitmap.recycle();
        return Uri.fromFile(file);
    }
}
