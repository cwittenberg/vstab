package app.vstab;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Comparator;

import static org.junit.Assert.*;

public final class SshIdentityPathTest {
    private File home;
    private SshConfigStore store;

    @Before public void prepare() throws Exception {
        home = Files.createTempDirectory("vstab-key-paths-").toFile();
        store = new SshConfigStore(home);
    }

    @After public void cleanup() throws Exception {
        try (java.util.stream.Stream<java.nio.file.Path> files = Files.walk(home.toPath())) {
            for (java.nio.file.Path path : files.sorted(Comparator.reverseOrder()).toArray(java.nio.file.Path[]::new))
                Files.deleteIfExists(path);
        }
    }

    @Test public void androidAndExportedLinuxPathsReadTheSamePrivateFile() throws Exception {
        File key = new File(home, ".ssh/key with space-%h");
        Files.write(key.toPath(), "same private key bytes".getBytes(StandardCharsets.UTF_8));
        for (String requested : Arrays.asList(key.getPath(), "~/.ssh/" + key.getName(),
                ".ssh/" + key.getName(), "/home/dev/.ssh/" + key.getName(),
                "/home/developer/.ssh/" + key.getName(), "/mnt/android/app/ssh/" + key.getName())) {
            File resolved = SshIdentityPath.resolve(home, requested);
            assertEquals(key.getCanonicalFile(), resolved);
            assertEquals("same private key bytes", new String(Files.readAllBytes(resolved.toPath()), StandardCharsets.UTF_8));
        }
    }

    @Test public void unrelatedGuestFilesAreNeverMistakenForExportedKeys() throws Exception {
        for (String requested : Arrays.asList("/home/dev/.ssh-other/key", "/home/other/.ssh/key",
                "/home/dev/project/key", "/mnt/android/app/ssh-other/key")) {
            assertEquals(new File(requested).getCanonicalFile(), SshIdentityPath.resolve(home, requested));
            assertEquals(requested, SshIdentityPath.portable(home, requested));
        }
    }

    @Test public void sharedMountTraversalCannotResolveOutsidePrivateSsh() throws Exception {
        for (String requested : Arrays.asList("/home/dev/.ssh/../../outside", "/mnt/android/app/ssh/../outside")) {
            try { SshIdentityPath.resolve(home, requested); fail("Shared root traversal accepted"); }
            catch (IOException expected) { assertTrue(expected.getMessage().contains("~/.ssh")); }
        }
    }

    @Test public void editingAResolvedHostKeepsIdentityPortableForLocalLinux() throws Exception {
        SshConfigStore.Host host = store.addFromCommand("ssh -i '~/.ssh/key with space' user@server.test", "work");
        store.saveHost(host.id, host.alias, host.hostname, host.port, host.user,
                host.identityPaths, true, "publickey");
        String persisted = store.readConfig().content;
        assertTrue(persisted.contains("IdentityFile \"~/.ssh/key with space\""));
        assertFalse(persisted.contains(home.getAbsolutePath()));
        assertEquals(new File(home, ".ssh/key with space").getPath(), store.find("work").identityFile);
    }

    @Test public void explicitIdentityOverridesAMigratedDocumentKey() throws Exception {
        SshConfigStore.Host configured = store.addFromCommand("ssh -i ~/.ssh/new-key user@server.test", "work");
        SavedHostStore.Host host = new SavedHostStore.Host(configured,
                new JSONObject().put("keyUri", "content://obsolete-provider/old-key"));
        assertTrue(configured.identityFilesSpecified);
        assertNull("The old document key must not shadow IdentityFile", host.key);
        assertTrue(host.useKey);
    }

    @Test public void editingExpandedIdentityDoesNotExpandLiteralPercentTokensAgain() throws Exception {
        SshConfigStore.Host host = store.addFromCommand("ssh -i '~/.ssh/%%h-%%n-%%r' user@server.test", "work");
        String resolved = host.identityFile;
        store.saveHost(host.id, host.alias, host.hostname, host.port, host.user,
                host.identityPaths, true, "publickey");
        assertEquals(resolved, store.find("work").identityFile);
        assertTrue(store.readConfig().content.contains("IdentityFile \"~/.ssh/%%h-%%n-%%r\""));
    }

    @Test public void identityNoneSuppressesLegacyAndDefaultIdentities() throws Exception {
        store.writeConfig("Host work\n User user\n IdentityFile none\n", store.readConfig().revision);
        SshConfigStore.Host configured = store.find("work");
        assertTrue(configured.identityFilesSpecified);
        assertTrue(configured.identityPaths.isEmpty());
        SavedHostStore.Host host = new SavedHostStore.Host(configured,
                new JSONObject().put("keyUri", "content://obsolete-provider/old-key"));
        assertNull(host.key);
        assertFalse(host.useKey);
        store.writeConfig("Host work\n User user\n", store.readConfig().revision);
        assertFalse(store.find("work").identityFilesSpecified);
    }
}
