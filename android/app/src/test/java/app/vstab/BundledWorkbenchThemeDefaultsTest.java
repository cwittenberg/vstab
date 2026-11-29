package app.vstab;

import static org.junit.Assert.*;
import org.json.JSONObject;
import org.junit.Test;

public class BundledWorkbenchThemeDefaultsTest {
    @Test public void darkDefaultUsesSupportedThemeAndRetainsOtherConfiguration() throws Exception {
        JSONObject defaults = new JSONObject().put("editor.fontSize", 15)
                .put("terminal.integrated.env.linux", new JSONObject().put("PATH", "/custom/bin"));
        JSONObject userSettings = new JSONObject().put("workbench.colorTheme", "Light Modern")
                .put("window.menuBarVisibility", "hidden");
        JSONObject configuration = new JSONObject().put("configurationDefaults", defaults)
                .put("userSettings", userSettings).put("userDataPath", "/home/developer/profile");

        BundledWorkbench.applyDarkAppearanceDefaults(configuration);

        assertSame(defaults, configuration.getJSONObject("configurationDefaults"));
        assertEquals("Dark Modern", defaults.getString("workbench.colorTheme"));
        assertEquals("Dark Modern", defaults.getString("workbench.preferredDarkColorTheme"));
        assertFalse(defaults.getBoolean("window.autoDetectColorScheme"));
        assertEquals("visible", defaults.getString("window.menuBarVisibility"));
        assertEquals(15, defaults.getInt("editor.fontSize"));
        assertEquals("/custom/bin", defaults.getJSONObject("terminal.integrated.env.linux").getString("PATH"));
        assertSame(userSettings, configuration.getJSONObject("userSettings"));
        assertEquals("Light Modern", userSettings.getString("workbench.colorTheme"));
        assertEquals("hidden", userSettings.getString("window.menuBarVisibility"));
        assertEquals("/home/developer/profile", configuration.getString("userDataPath"));
    }

    @Test public void freshWorkspaceStartsWithTheDarkThemeColors() throws Exception {
        JSONObject configuration = new JSONObject();
        BundledWorkbench.applyDarkAppearanceDefaults(configuration);
        JSONObject initial = configuration.getJSONObject("initialColorTheme");
        assertEquals("dark", initial.getString("themeType"));
        assertEquals("#1f1f1f", initial.getJSONObject("colors").getString("editor.background"));
        assertEquals("#cccccc", initial.getJSONObject("colors").getString("editor.foreground"));
    }

    @Test public void startupBackgroundIsDarkBeforeWorkbenchScriptsRun() {
        String html = "<html><head><style>#vscode-startup-fallback{background-color:#f8f8f8;}</style>"
                + "</head><body><script>existingBootstrap()</script></body></html>";
        String result = BundledWorkbench.darkStartupBackground(html);
        assertTrue(result.contains("html,body{background-color:#1f1f1f;}"));
        assertTrue(result.indexOf("#vscode-startup-fallback{background-color:#1f1f1f;color:#cccccc;}")
                > result.indexOf("background-color:#f8f8f8"));
        assertTrue(result.contains("<script>existingBootstrap()</script>"));
    }
}
