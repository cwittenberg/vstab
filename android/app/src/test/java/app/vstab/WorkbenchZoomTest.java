package app.vstab;

import android.view.KeyEvent;
import java.nio.charset.StandardCharsets;
import org.junit.Test;
import static org.junit.Assert.*;

public final class WorkbenchZoomTest {
    @Test public void desktopAndNumpadShortcutsRequireControl() {
        int ctrl = KeyEvent.META_CTRL_ON;
        for (int key : new int[]{KeyEvent.KEYCODE_PLUS, KeyEvent.KEYCODE_EQUALS,
                KeyEvent.KEYCODE_NUMPAD_ADD, KeyEvent.KEYCODE_NUMPAD_EQUALS}) {
            assertEquals(WorkbenchZoom.IN, WorkbenchZoom.shortcut(key, ctrl));
            assertEquals(WorkbenchZoom.IN, WorkbenchZoom.shortcut(key, ctrl | KeyEvent.META_SHIFT_ON));
            assertEquals(WorkbenchZoom.NONE, WorkbenchZoom.shortcut(key, 0));
        }
        for (int key : new int[]{KeyEvent.KEYCODE_MINUS, KeyEvent.KEYCODE_NUMPAD_SUBTRACT})
            assertEquals(WorkbenchZoom.OUT, WorkbenchZoom.shortcut(key, ctrl));
        for (int key : new int[]{KeyEvent.KEYCODE_NUMPAD_0}) {
            assertEquals(WorkbenchZoom.RESET, WorkbenchZoom.shortcut(key, ctrl));
            assertEquals(WorkbenchZoom.NONE, WorkbenchZoom.shortcut(key, ctrl | KeyEvent.META_SHIFT_ON));
        }
        assertEquals(WorkbenchZoom.IN, WorkbenchZoom.shortcut(KeyEvent.KEYCODE_EQUALS, KeyEvent.META_CTRL_LEFT_ON));
        assertEquals(WorkbenchZoom.OUT, WorkbenchZoom.shortcut(KeyEvent.KEYCODE_MINUS, KeyEvent.META_CTRL_RIGHT_ON));
    }

    @Test public void typingAndOtherModifiedShortcutsAreLeftAlone() {
        for (int modifier : new int[]{0, KeyEvent.META_SHIFT_ON, KeyEvent.META_ALT_ON,
                KeyEvent.META_CTRL_ON | KeyEvent.META_ALT_ON,
                KeyEvent.META_CTRL_ON | KeyEvent.META_META_ON,
                KeyEvent.META_CTRL_ON | KeyEvent.META_FUNCTION_ON})
            assertEquals(WorkbenchZoom.NONE, WorkbenchZoom.shortcut(KeyEvent.KEYCODE_EQUALS, modifier));
        assertEquals(WorkbenchZoom.NONE, WorkbenchZoom.shortcut(KeyEvent.KEYCODE_A, KeyEvent.META_CTRL_ON));
        assertEquals(WorkbenchZoom.NONE, WorkbenchZoom.shortcut(KeyEvent.KEYCODE_0, KeyEvent.META_CTRL_ON));
    }

    @Test public void zoomStepsMatchDesktopAndStopAtItsBounds() {
        assertEquals(1, WorkbenchZoom.nextLevel(0, WorkbenchZoom.IN));
        assertEquals(0, WorkbenchZoom.nextLevel(1, WorkbenchZoom.OUT));
        assertEquals(-1, WorkbenchZoom.nextLevel(0, WorkbenchZoom.OUT));
        assertEquals(8, WorkbenchZoom.nextLevel(8, WorkbenchZoom.IN));
        assertEquals(-8, WorkbenchZoom.nextLevel(-8, WorkbenchZoom.OUT));
        assertEquals(0, WorkbenchZoom.nextLevel(-8, WorkbenchZoom.RESET));
        assertTrue(WorkbenchZoom.viewport(1).contains("initial-scale=1.2,"));
        assertTrue(WorkbenchZoom.viewport(-1).contains("initial-scale=0.8333333333333334,"));
    }

    @Test public void reloadUsesCurrentZoomWithoutChangingOtherStartupContent() {
        String source = "<head><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />"
                + "<meta name=\"other\" content=\"keep\" /></head><body>editor</body>";
        String zoomed = new String(WorkbenchZoom.startup(source.getBytes(StandardCharsets.UTF_8), 2), StandardCharsets.UTF_8);
        assertEquals(source.replace("width=device-width, initial-scale=1", WorkbenchZoom.viewport(2)), zoomed);
        String reset = new String(WorkbenchZoom.startup(zoomed.getBytes(StandardCharsets.UTF_8), 0), StandardCharsets.UTF_8);
        assertEquals(source.replace("width=device-width, initial-scale=1", WorkbenchZoom.viewport(0)), reset);
    }
}
