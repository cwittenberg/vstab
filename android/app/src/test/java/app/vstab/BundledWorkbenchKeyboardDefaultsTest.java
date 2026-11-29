package app.vstab;

import static org.junit.Assert.*;
import org.json.JSONObject;
import org.junit.Test;

public final class BundledWorkbenchKeyboardDefaultsTest {
    @Test public void androidDispatchDefaultUsesAvailableKeyCodesWithoutChangingUserChoice() throws Exception {
        JSONObject user = new JSONObject().put("keyboard.dispatch", "code");
        JSONObject defaults = new JSONObject().put("editor.fontSize", 16);
        JSONObject configuration = new JSONObject().put("configurationDefaults", defaults).put("userSettings", user);

        BundledWorkbench.applyDarkAppearanceDefaults(configuration);

        assertEquals("keyCode", defaults.getString("keyboard.dispatch"));
        assertEquals(16, defaults.getInt("editor.fontSize"));
        assertSame(user, configuration.getJSONObject("userSettings"));
        assertEquals("code", user.getString("keyboard.dispatch"));
    }
}
