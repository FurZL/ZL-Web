package cn.furzl.app;

import android.animation.ValueAnimator;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;
import static android.widget.LinearLayout.LayoutParams;

/** The picker is native. These styles never run in a school document. */
final class EnrollmentStyle {
    final int ink, sub, green, paper, mint, soft, orange, honey, line, shadow, danger;
    final Context context;

    EnrollmentStyle(Context context) {
        this.context = context;
        ink = context.getColor(R.color.course_ink);
        sub = context.getColor(R.color.course_sub);
        green = context.getColor(R.color.colorPrimary);
        paper = context.getColor(R.color.colorPrimaryDark);
        mint = context.getColor(R.color.course_mint);
        soft = context.getColor(R.color.course_mint_soft);
        orange = context.getColor(R.color.colorAccent);
        honey = context.getColor(R.color.course_honey_soft);
        line = context.getColor(R.color.course_line);
        shadow = context.getColor(R.color.course_shadow);
        danger = context.getColor(R.color.course_danger);
    }

    int dp(int value) { return Math.round(value * context.getResources().getDisplayMetrics().density); }

    GradientDrawable shape(int fill, int border, int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setCornerRadius(dp(radius));
        d.setColor(fill);
        if (border != 0) d.setStroke(dp(border == ink ? 2 : 1), border);
        return d;
    }

    LayerDrawable sticker(int fill, int border, int shade, int radius) {
        LayerDrawable stack = new LayerDrawable(new android.graphics.drawable.Drawable[] {
            shape(shade, 0, radius), shape(fill, border, radius)
        });
        stack.setLayerInset(0, dp(2), dp(3), 0, 0);
        stack.setLayerInset(1, 0, 0, dp(2), dp(3));
        return stack;
    }

    LinearLayout block(LinearLayout parent, boolean horizontal, int top) {
        LinearLayout box = new LinearLayout(context);
        box.setOrientation(horizontal ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        if (horizontal) box.setGravity(Gravity.CENTER_VERTICAL);
        LayoutParams p = new LayoutParams(MATCH_PARENT, WRAP_CONTENT);
        p.topMargin = dp(top);
        parent.addView(box, p);
        return box;
    }

    TextView label(LinearLayout parent, String value, int size, boolean bold) {
        TextView t = new TextView(context);
        t.setText(value);
        t.setTextColor(bold ? ink : sub);
        t.setTextSize(size);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, dp(3), 0, dp(3));
        t.setLineSpacing(dp(2), 1);
        parent.addView(t, new LayoutParams(WRAP_CONTENT, WRAP_CONTENT));
        return t;
    }

    void flex(View v) {
        v.setLayoutParams(new LayoutParams(0, WRAP_CONTENT, 1));
    }

    void chip(TextView t, boolean amber) {
        t.setTextColor(amber ? ink : green);
        t.setBackground(shape(amber ? honey : soft, 0, 10));
        t.setPadding(dp(9), dp(4), dp(9), dp(4));
    }

    void pill(Button b, boolean primary) {
        b.setBackgroundTintList(null);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(mint),
            sticker(primary ? orange : Color.WHITE, ink, primary ? ink : shadow, 26), null));
        b.setStateListAnimator(null);
        b.setAllCaps(false);
        b.setTextColor(ink);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextSize(14);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setMinHeight(dp(48));
        b.setPadding(dp(14), dp(5), dp(15), dp(8));
    }

    Button button(LinearLayout parent, String name, boolean primary, View.OnClickListener listener) {
        Button b = new Button(context);
        pill(b, primary);
        b.setText(name);
        b.setFilterTouchesWhenObscured(true);
        b.setOnClickListener(listener);
        parent.addView(b, new LayoutParams(WRAP_CONTENT, WRAP_CONTENT));
        return b;
    }

    void enter(View v, int index) {
        if (!ValueAnimator.areAnimatorsEnabled()) return;
        v.setTranslationY(dp(12));
        v.setAlpha(0f);
        v.animate().translationY(0).alpha(1).setStartDelay(Math.min(index, 5) * 26L)
            .setInterpolator(new DecelerateInterpolator()).setDuration(260).start();
    }
}
