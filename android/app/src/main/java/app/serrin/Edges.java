package app.serrin;

import android.graphics.Insets;
import android.os.Build;
import android.view.View;
import android.view.WindowInsets;

/**
 * From Android 15 apps draw behind the system bars and the keyboard. Older versions make room themselves.
 * Give it the view around a scroll view: that one only scrolls to the focused field when its own size changes.
 */
final class Edges {
    static void clear(View root) {
        if (Build.VERSION.SDK_INT < 35) return;
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets edge = insets.getInsets(
                WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(edge.left, edge.top, edge.right, edge.bottom);
            return WindowInsets.CONSUMED;
        });
    }

    private Edges() {}
}
