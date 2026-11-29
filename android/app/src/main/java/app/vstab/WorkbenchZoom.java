package app.vstab;

import android.content.Context;
import android.view.KeyEvent;
import android.webkit.WebView;

import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Whole-workbench zoom, shared by local and SSH windows. */
final class WorkbenchZoom {
    static final int NONE = 0, IN = 1, OUT = -1, RESET = 2;
    static final int MIN_LEVEL = -8, MAX_LEVEL = 8;
    private static final String PREFERENCES = "workbench-ui", LEVEL = "zoomLevel";
    private static final Pattern VIEWPORT = Pattern.compile(
            "(<meta\\s+name=\"viewport\"\\s+content=\")[^\"]*(\"\\s*/?>)", Pattern.CASE_INSENSITIVE);

    static int shortcut(int keyCode, int modifiers) {
        if ((modifiers & KeyEvent.META_CTRL_MASK) == 0
                || (modifiers & (KeyEvent.META_ALT_MASK | KeyEvent.META_META_MASK
                | KeyEvent.META_SYM_ON | KeyEvent.META_FUNCTION_ON)) != 0) return NONE;
        switch (keyCode) {
            case KeyEvent.KEYCODE_PLUS:
            case KeyEvent.KEYCODE_EQUALS:
            case KeyEvent.KEYCODE_NUMPAD_ADD:
            case KeyEvent.KEYCODE_NUMPAD_EQUALS:
                return IN;
            case KeyEvent.KEYCODE_MINUS:
            case KeyEvent.KEYCODE_NUMPAD_SUBTRACT:
                return OUT;
            case KeyEvent.KEYCODE_NUMPAD_0:
                return (modifiers & KeyEvent.META_SHIFT_MASK) == 0 ? RESET : NONE;
            default:
                return NONE;
        }
    }

    static int clamp(int level) { return Math.max(MIN_LEVEL, Math.min(MAX_LEVEL, level)); }

    static int nextLevel(int level, int action) {
        level = clamp(level);
        return action == RESET ? 0 : clamp(level + (action == IN ? 1 : action == OUT ? -1 : 0));
    }

    static int load(Context context) {
        return clamp(context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getInt(LEVEL, 0));
    }

    static void save(Context context, int level) {
        context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit().putInt(LEVEL, clamp(level)).apply();
    }

    static String viewport(int level) {
        String factor = Double.toString(Math.pow(1.2, clamp(level)));
        return "width=device-width, initial-scale=" + factor + ", minimum-scale=" + factor
                + ", maximum-scale=" + factor + ", user-scalable=no";
    }

    static byte[] startup(byte[] html, int level) {
        Matcher viewport = VIEWPORT.matcher(new String(html, StandardCharsets.UTF_8));
        return viewport.replaceFirst("$1" + viewport(level) + "$2").getBytes(StandardCharsets.UTF_8);
    }

    static void apply(WebView view, int level) {
        // Viewport scaling changes the browser's layout dimensions as well as
        // every rendered font/control. Text zoom and CSS transforms do not.
        // Wide viewport support must be enabled to allow scales below 100%.
        view.evaluateJavascript("(()=>{const m=document.querySelector('meta[name=\"viewport\"]');"
                + "if(!m||m.content==='" + viewport(level) + "')return;m.content='" + viewport(level) + "';"
                + "requestAnimationFrame(()=>requestAnimationFrame(()=>window.dispatchEvent(new Event('resize'))));})()", null);
    }
}
