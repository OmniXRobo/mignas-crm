package com.omnixglobalai.portal;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.AnimatorSet;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;

/**
 * The opening shot: the gold OmniX globe rises out of a deep-blue night with a breathing halo,
 * a light sweep runs across the gold, the tagline fades in, and a neon line runs underneath while
 * the portal loads behind it. Drawn natively, so it is smooth even while the page is still loading.
 * It leaves once the portal has drawn and at least {@link #MIN_MS} have passed (never later than
 * {@link #MAX_MS}).
 */
final class IntroView extends View {

    private static final long MIN_MS = 1600;
    private static final long MAX_MS = 9000;

    private final Runnable onGone;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final long started = System.currentTimeMillis();
    private final Bitmap logo;
    private final String tagline;
    private final float dp;

    private final Paint bg = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint halo = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint img = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint shine = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint track = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint bar = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint star = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF box = new RectF();
    private final float[][] stars = new float[48][3];

    private float rise; // 0 → 1: logo grows in
    private float sweep = -1f; // light sweep position across the logo, 0 → 1
    private float breath; // halo pulse, 0 → 1 → 0
    private float words; // tagline fade
    private float run; // neon line position
    private boolean leaving;
    private ValueAnimator loop;

    IntroView(Context c, Runnable onGone) {
        super(c);
        this.onGone = onGone;
        dp = c.getResources().getDisplayMetrics().density;
        logo = BitmapFactory.decodeResource(c.getResources(), R.drawable.intro_logo);
        tagline = c.getString(R.string.intro_tagline);
        setClickable(true); // nothing behind is tappable until the portal is shown
        setLayerType(LAYER_TYPE_HARDWARE, null);
        shine.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.SRC_ATOP));
        text.setTextAlign(Paint.Align.CENTER);
        text.setFakeBoldText(true);
        text.setTextSize(13 * dp);
        text.setLetterSpacing(0.38f);
        track.setColor(Color.argb(40, 255, 255, 255));
        java.util.Random r = new java.util.Random(7);
        for (float[] s : stars) {
            s[0] = r.nextFloat();
            s[1] = r.nextFloat();
            s[2] = r.nextFloat();
        }
    }

    void play() {
        ValueAnimator in = ValueAnimator.ofFloat(0f, 1f);
        in.setDuration(900);
        in.setInterpolator(new OvershootInterpolator(1.15f));
        in.addUpdateListener(a -> rise = (float) a.getAnimatedValue());

        ValueAnimator say = ValueAnimator.ofFloat(0f, 1f);
        say.setStartDelay(550);
        say.setDuration(700);
        say.setInterpolator(new DecelerateInterpolator());
        say.addUpdateListener(a -> words = (float) a.getAnimatedValue());

        AnimatorSet set = new AnimatorSet();
        set.playTogether(in, say);
        set.start();

        // One clock for everything that keeps moving: sweep, halo and neon line.
        loop = ValueAnimator.ofFloat(0f, 1f);
        loop.setDuration(1800);
        loop.setRepeatCount(ValueAnimator.INFINITE);
        loop.addUpdateListener(a -> {
            float t = (float) a.getAnimatedValue();
            long since = System.currentTimeMillis() - started;
            sweep = since < 500 ? -1f : t;
            breath = (float) (0.5 - 0.5 * Math.cos(t * 2 * Math.PI));
            run = t;
            invalidate();
        });
        loop.start();
        main.postDelayed(this::leave, MAX_MS);
    }

    /** The portal has drawn its first page. */
    void pageReady() {
        long left = MIN_MS - (System.currentTimeMillis() - started);
        main.postDelayed(this::leave, Math.max(0, left));
    }

    private void leave() {
        if (leaving) return;
        leaving = true;
        main.removeCallbacksAndMessages(null);
        ObjectAnimator out = ObjectAnimator.ofFloat(this, View.ALPHA, 1f, 0f);
        out.setDuration(450);
        out.addListener(
            new AnimatorListenerAdapter() {
                @Override
                public void onAnimationEnd(Animator animation) {
                    if (loop != null) loop.cancel();
                    if (getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) getParent()).removeView(IntroView.this);
                    onGone.run();
                }
            }
        );
        out.start();
        animate().scaleX(1.08f).scaleY(1.08f).setDuration(450).start();
    }

    @Override
    protected void onSizeChanged(int w, int h, int ow, int oh) {
        float cx = w / 2f;
        float cy = h * 0.44f;
        bg.setShader(new RadialGradient(cx, cy, Math.max(w, h) * 0.75f, new int[] { 0xFF15214D, 0xFF0A1030, 0xFF05070F }, new float[] { 0f, 0.45f, 1f }, Shader.TileMode.CLAMP));
        float r = Math.min(w, h) * 0.42f;
        halo.setShader(new RadialGradient(cx, cy, r, new int[] { 0x66F5B82E, 0x2222D3EE, 0x00000000 }, new float[] { 0f, 0.55f, 1f }, Shader.TileMode.CLAMP));
        float textY = cy + Math.min(w, h) * 0.36f;
        text.setShader(new LinearGradient(cx - 120 * dp, textY, cx + 120 * dp, textY, new int[] { 0xFFB8862B, 0xFFFFE7A3, 0xFFF5B82E, 0xFFB8862B }, null, Shader.TileMode.CLAMP));
    }

    @Override
    protected void onDraw(Canvas c) {
        int w = getWidth();
        int h = getHeight();
        float cx = w / 2f;
        float cy = h * 0.44f;
        c.drawRect(0, 0, w, h, bg);

        // A slow field of twinkling stars.
        for (float[] s : stars) {
            float tw = (float) (0.5 + 0.5 * Math.sin((run + s[2]) * 2 * Math.PI));
            star.setColor(Color.argb((int) (40 + 120 * tw * s[2]), 180, 210, 255));
            c.drawCircle(s[0] * w, s[1] * h, (0.6f + 1.2f * s[2]) * dp, star);
        }

        // Breathing halo behind the globe.
        float pulse = 0.92f + 0.12f * breath;
        c.save();
        c.scale(pulse * Math.min(1f, rise), pulse * Math.min(1f, rise), cx, cy);
        c.drawCircle(cx, cy, Math.min(w, h) * 0.42f, halo);
        c.restore();

        // The logo grows in, then a light sweep runs across the gold only.
        if (logo != null) {
            float size = Math.min(w, h) * 0.56f * (0.72f + 0.28f * rise);
            box.set(cx - size / 2, cy - size / 2, cx + size / 2, cy + size / 2);
            img.setAlpha((int) (255 * Math.max(0f, Math.min(1f, rise))));
            int layer = c.saveLayer(box, null);
            c.drawBitmap(logo, null, box, img);
            if (sweep >= 0f) {
                float x = box.left - size * 0.6f + sweep * size * 2.2f;
                shine.setShader(new LinearGradient(x, box.top, x + size * 0.45f, box.top + size * 0.3f, new int[] { 0x00FFFFFF, 0x88FFFFFF, 0x00FFFFFF }, new float[] { 0f, 0.5f, 1f }, Shader.TileMode.CLAMP));
                c.drawRect(box, shine);
            }
            c.restoreToCount(layer);
        }

        // Tagline in gold.
        float textY = cy + Math.min(w, h) * 0.36f;
        text.setAlpha((int) (255 * words));
        c.drawText(tagline, cx, textY + (1 - words) * 10 * dp, text);

        // Neon loading line.
        float lineW = 150 * dp;
        float lineY = textY + 26 * dp;
        float lh = 3 * dp;
        track.setAlpha((int) (40 * words));
        c.drawRoundRect(cx - lineW / 2, lineY, cx + lineW / 2, lineY + lh, lh, lh, track);
        float seg = lineW * 0.38f;
        float start = cx - lineW / 2 - seg + run * (lineW + seg);
        float l = Math.max(cx - lineW / 2, start);
        float r = Math.min(cx + lineW / 2, start + seg);
        if (r > l) {
            bar.setShader(new LinearGradient(start, 0, start + seg, 0, new int[] { 0x0022D3EE, 0xFF22D3EE, 0xFFF5B82E, 0x00F5B82E }, null, Shader.TileMode.CLAMP));
            bar.setAlpha((int) (255 * words));
            c.drawRoundRect(l, lineY, r, lineY + lh, lh, lh, bar);
        }
    }
}
