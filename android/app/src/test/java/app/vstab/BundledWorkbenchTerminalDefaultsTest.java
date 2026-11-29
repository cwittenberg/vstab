package app.vstab;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

public class BundledWorkbenchTerminalDefaultsTest {
    @Test public void localPromptMergesWithoutReplacingOtherEnvironmentDefaults() throws Exception {
        JSONObject environment = new JSONObject().put("PATH", "/custom/bin:/usr/bin")
                .put("HOME", "/home/developer").put("PROMPT_COMMAND", "previous-default");
        JSONObject defaults = new JSONObject().put("terminal.integrated.env.linux", environment);

        BundledWorkbench.applyLocalTerminalPrompt(defaults, true);

        assertSame(environment, defaults.getJSONObject("terminal.integrated.env.linux"));
        assertEquals("/custom/bin:/usr/bin", environment.getString("PATH"));
        assertEquals("/home/developer", environment.getString("HOME"));
        assertEquals("PS1='\\[\\e[1;32m\\]\\u@\\h\\[\\e[0m\\]:"
                + "\\[\\e[1;34m\\]\\w\\[\\e[0m\\]\\$ '", environment.getString("PROMPT_COMMAND"));
        assertFalse(environment.has("USER"));
        assertFalse(environment.has("LOGNAME"));
    }

    @Test public void remoteSshSessionsRetainTheirOwnPromptAndConfiguration() throws Exception {
        JSONObject defaults = new JSONObject().put("editor.fontSize", 15)
                .put("terminal.integrated.env.linux", new JSONObject().put("PROMPT_COMMAND", "remote-hook"));
        String before = defaults.toString();

        BundledWorkbench.applyLocalTerminalPrompt(defaults, false);

        assertEquals(before, defaults.toString());
    }

    @Test public void emptyLocalDefaultsAddOnlyThePromptPreference() throws Exception {
        JSONObject defaults = new JSONObject().put("editor.fontSize", 15);

        BundledWorkbench.applyLocalTerminalPrompt(defaults, true);

        JSONObject environment = defaults.getJSONObject("terminal.integrated.env.linux");
        assertEquals(1, environment.length());
        assertTrue(environment.has("PROMPT_COMMAND"));
        assertEquals(15, defaults.getInt("editor.fontSize"));
    }
}
