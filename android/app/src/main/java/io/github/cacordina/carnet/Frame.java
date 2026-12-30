package io.github.cacordina.carnet;

/**
 * Une image de la caméra (YUV 4:2:0, dans le sens du capteur) remise droite, coupée aux proportions d'une carte et réduite :
 * exactement ce que montre l'aperçu autour du cadre (voir ScanActivity). Sans rien d'Android : se teste avec Java seul.
 */
final class Frame {
    static final float CARD_RATIO = 63f / 88f;

    byte[] y = {}, u = {}, v = {};
    int yStride, uvStride, uvStep; // octets d'une ligne, et entre deux valeurs de couleur
    int width, height;
    float share = 1, down = 0.5f; // partie rendue : part de la largeur de l'image droite, et place de son milieu en hauteur

    /** Taille { largeur, hauteur } de l'image rendue, au plus `max` de large. `rotation` : quart de tour, sens des aiguilles, qui remet l'image droite. */
    int[] size(int rotation, int max) {
        int[] crop = crop(rotation);
        int w = Math.max(1, Math.min(max, crop[2]));
        return new int[] {w, Math.max(1, Math.round(w * crop[3] / (float) crop[2]))};
    }

    /** Partie rendue de l'image droite, aux proportions d'une carte, au milieu en largeur : { x, y, largeur, hauteur }. */
    private int[] crop(int rotation) {
        boolean side = rotation % 180 != 0;
        int fullW = side ? height : width, fullH = side ? width : height;
        int w = Math.max(1, Math.min(fullW, Math.round(fullW * share))), h = Math.round(w / CARD_RATIO);
        if (h > fullH) { h = fullH; w = Math.round(fullH * CARD_RATIO); }
        return new int[] {(fullW - w) / 2, Math.max(0, Math.min(fullH - h, Math.round(fullH * down - h / 2f))), w, h};
    }

    /** Pixels ARGB de l'image droite, de taille size(rotation, max). La lumière est moyennée, pour ne pas perdre les détails fins. */
    int[] argb(int rotation, int max) {
        int[] crop = crop(rotation), size = size(rotation, max);
        int w = size[0], h = size[1], n = Math.max(1, crop[2] / w);
        int[] out = new int[w * h];
        for (int oy = 0; oy < h; oy++) {
            int uy = crop[1] + (int) ((long) oy * crop[3] / h);
            for (int ox = 0; ox < w; ox++) {
                int ux = crop[0] + (int) ((long) ox * crop[2] / w);
                int light = 0;
                for (int dy = 0; dy < n; dy++) for (int dx = 0; dx < n; dx++) light += y[at(ux + dx, uy + dy, rotation)] & 0xFF;
                int middle = at(ux + n / 2, uy + n / 2, rotation);
                int chroma = (middle / yStride / 2) * uvStride + (middle % yStride / 2) * uvStep;
                out[oy * w + ox] = color(light / (n * n), (u[chroma] & 0xFF) - 128, (v[chroma] & 0xFF) - 128);
            }
        }
        return out;
    }

    /** Place, dans `y`, du point (ux, uy) de l'image droite. */
    private int at(int ux, int uy, int rotation) {
        int sx, sy;
        switch (rotation) {
            case 90: sx = uy; sy = height - 1 - ux; break;
            case 180: sx = width - 1 - ux; sy = height - 1 - uy; break;
            case 270: sx = width - 1 - uy; sy = ux; break;
            default: sx = ux; sy = uy;
        }
        return Math.max(0, Math.min(height - 1, sy)) * yStride + Math.max(0, Math.min(width - 1, sx));
    }

    private static int color(int light, int cb, int cr) {
        int r = light + ((359 * cr) >> 8), g = light - ((88 * cb + 183 * cr) >> 8), b = light + ((454 * cb) >> 8);
        return 0xFF000000 | clamp(r) << 16 | clamp(g) << 8 | clamp(b);
    }

    private static int clamp(int value) { return value < 0 ? 0 : Math.min(value, 255); }
}
