package app.vstab;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;

public class LinuxGuestIdentityTest {
    @Test public void newGuestsUseTheirRealDevAccountAndHome() throws Exception {
        LinuxGuestIdentity identity = LinuxGuestIdentity.fromReport(new JSONObject()
                .put("username", "dev").put("home", "/home/dev"));
        assertEquals("dev", identity.username);
        assertEquals("/home/dev", identity.home);
    }

    @Test public void renamedGuestsKeepTheirInstalledHome() throws Exception {
        LinuxGuestIdentity identity = LinuxGuestIdentity.fromReport(new JSONObject()
                .put("username", "dev").put("home", "/home/developer"));
        assertEquals("dev", identity.username);
        assertEquals("/home/developer", identity.home);
    }

    @Test public void guestsWithoutAccountReportingRetainLegacyIdentity() throws Exception {
        LinuxGuestIdentity identity = LinuxGuestIdentity.fromReport(new JSONObject());
        assertEquals("developer", identity.username);
        assertEquals("/home/developer", identity.home);
    }

    @Test public void incompleteOrUnsupportedAccountsAreRejected() throws Exception {
        for (JSONObject report : new JSONObject[]{
                new JSONObject().put("username", "root").put("home", "/root"),
                new JSONObject().put("username", "dev"),
                new JSONObject().put("home", "/home/dev"),
                new JSONObject().put("username", 1000).put("home", "/home/dev")})
            assertThrows(IOException.class, () -> LinuxGuestIdentity.fromReport(report));
    }

    @Test public void invalidHomeDirectoriesAreRejected() throws Exception {
        for (String home : new String[]{"", "home/dev", "/", "/home/../root", "/home/dev/", "/home/dev\n", "/home/dev\0"}) {
            JSONObject report = new JSONObject().put("username", "dev").put("home", home);
            assertThrows(IOException.class, () -> LinuxGuestIdentity.fromReport(report));
        }
    }
}
