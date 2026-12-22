package io.github.cacordina.carnet;

import android.graphics.RectF;

/** Le cadre posé sur les cartes : centre et largeur, en fractions de l'écran, aux proportions d'une carte. */
final class Frame {
    static final float RATIO = 63f / 88f;

    float x = 0.55f, y = 0.48f, w = 0.8f; // un live en plein écran montre la carte presque sur toute la largeur

    /** En pixels d'un écran width × height, ramené à l'intérieur. */
    RectF rect(int width, int height) {
        float pw = Math.min(Math.max(w * width, 0.06f * width), Math.min(width, height * RATIO));
        float ph = pw / RATIO;
        float cx = clamp(x * width, pw / 2, width - pw / 2), cy = clamp(y * height, ph / 2, height - ph / 2);
        return new RectF(cx - pw / 2, cy - ph / 2, cx + pw / 2, cy + ph / 2);
    }

    void set(RectF r, int width, int height) {
        x = r.centerX() / width;
        y = r.centerY() / height;
        w = r.width() / width;
    }

    static float clamp(float v, float min, float max) { return Math.max(min, Math.min(max, v)); }
}
