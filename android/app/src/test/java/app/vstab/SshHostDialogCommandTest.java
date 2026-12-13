package app.vstab;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Comparator;

import static org.junit.Assert.*;

/** Round trips form answers through the actual SSH config parser. */
public final class SshHostDialogCommandTest {
    private File home;
    private SshConfigStore store;

    @Before public void setup() throws Exception {
        home = Files.createTempDirectory("vstab-ssh-form-").toFile(); store = new SshConfigStore(home);
    }
    @After public void cleanup() throws Exception {
        if (home != null) try (java.util.stream.Stream<java.nio.file.Path> paths = Files.walk(home.toPath())) {
            paths.sorted(Comparator.reverseOrder()).forEach(path -> {
                try { Files.deleteIfExists(path); } catch (IOException error) { throw new RuntimeException(error); }
            });
        }
    }

    @Test public void chosenIdentityAndNonstandardPortReachTheSavedHost() throws Exception {
        SshConfigStore.Host host = store.addFromCommand(SshHostDialog.command("example.org", "developer", "2222", "~/.ssh/keys/1234.key", true));
        assertEquals("example.org", host.hostname); assertEquals("developer", host.user); assertEquals(2222, host.port);
        assertEquals(new File(home, ".ssh/keys/1234.key").getCanonicalPath(), host.identityFile);
        assertTrue(host.identitiesOnly); assertTrue(host.connectable);
    }

    @Test public void identityPathsWithSpacesQuotesAndCommentCharactersStayOnePath() throws Exception {
        String identity = "~/.ssh/key with # spaces and \"quotes\"";
        SshConfigStore.Host host = store.addFromCommand(SshHostDialog.command("[2001:db8::1]", "developer", "00022", identity, true));
        assertEquals("2001:db8::1", host.hostname); assertEquals(22, host.port);
        assertEquals(new File(home, identity.substring(2)).getAbsolutePath(), host.identityFile);
        assertTrue(host.identitiesOnly); assertTrue(host.connectable);
        assertEquals(1, host.identityPaths.size());
    }

    @Test public void passwordSelectionDoesNotReuseAnEarlierKeyPath() throws Exception {
        SshConfigStore.Host host = store.addFromCommand(SshHostDialog.command("localhost", "alice", "22", "~/.ssh/previous-key", false));
        assertEquals("password", host.preferredAuthentications);
        assertEquals(0, host.identityPaths.size()); assertFalse(host.identitiesOnly);
        assertFalse(store.readConfig().content.contains("IdentityFile"));
    }

    @Test public void invalidFormAnswersCannotInjectOptionsOrConfigBlocks() {
        for (String value : new String[]{"", "ssh user@example.org", "-oProxyCommand=x", "bad\nhost", "example.org/path"})
            assertThrows(IllegalArgumentException.class, () -> SshHostDialog.command(value, "developer", "22", "~/.ssh/key", true));
        for (String value : new String[]{"", "user name", "user@host", "user/path", "user\nHost another", "user\0name"})
            assertThrows(IllegalArgumentException.class, () -> SshHostDialog.command("example.org", value, "22", "~/.ssh/key", true));
        for (String value : new String[]{"", "0", "65536", "22.5", "-1", "22;exit", "999999999999999999999"})
            assertThrows(IllegalArgumentException.class, () -> SshHostDialog.command("example.org", "developer", value, "~/.ssh/key", true));
        for (String value : new String[]{"", "key\nHost injected", "key\rnext", "key\0tail"})
            assertThrows(IllegalArgumentException.class, () -> SshHostDialog.command("example.org", "developer", "22", value, true));
    }
}
