package io.github.cacordina.carnet;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.MotionEvent;
import android.view.View;

/** Réglage du cadre, en plein écran par-dessus Whatnot : glisser le déplace, le coin en bas à droite règle sa taille. */
final class FrameView extends View {
    private final Frame frame;
    private final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG), shade = new Paint(), dot = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final float dp;
    private boolean resizing;
    private float dx, dy;

    FrameView(Context context, Frame frame) {
        super(context);
        this.frame = frame;
        dp = context.getResources().getDisplayMetrics().density;
        line.setStyle(Paint.Style.STROKE);
        line.setStrokeWidth(3 * dp);
        line.setColor(Color.rgb(0xF2, 0xC1, 0x4E));
        dot.setColor(line.getColor());
        shade.setColor(0x59000000);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        int w = getWidth(), h = getHeight();
        RectF r = frame.rect(w, h);
        canvas.drawRect(0, 0, w, r.top, shade);
        canvas.drawRect(0, r.bottom, w, h, shade);
        canvas.drawRect(0, r.top, r.left, r.bottom, shade);
        canvas.drawRect(r.right, r.top, w, r.bottom, shade);
        canvas.drawRoundRect(r, 6 * dp, 6 * dp, line);
        canvas.drawCircle(r.right, r.bottom, 11 * dp, dot);
    }

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent event) {
        int w = getWidth(), h = getHeight();
        RectF r = frame.rect(w, h);
        float x = event.getX(), y = event.getY();
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                resizing = Math.hypot(x - r.right, y - r.bottom) < 40 * dp;
                boolean inside = r.contains(x, y);
                dx = inside ? r.centerX() - x : 0; // hors du cadre : il vient se centrer sous le doigt
                dy = inside ? r.centerY() - y : 0;
                break;
            case MotionEvent.ACTION_MOVE:
                break;
            default:
                return true;
        }
        if (resizing) {
            // le coin en haut à gauche reste en place
            float width = Frame.clamp(x - r.left, 0.06f * w, Math.min(w - r.left, (h - r.top) * Frame.RATIO));
            r.right = r.left + width;
            r.bottom = r.top + width / Frame.RATIO;
        } else {
            r.offset(x + dx - r.centerX(), y + dy - r.centerY());
        }
        frame.set(r, w, h);
        frame.set(frame.rect(w, h), w, h);
        invalidate();
        return true;
    }
}
