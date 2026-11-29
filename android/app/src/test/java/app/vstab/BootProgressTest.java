package app.vstab;

import java.util.concurrent.atomic.AtomicLong;
import org.junit.Test;
import static org.junit.Assert.*;

public final class BootProgressTest {
    @Test public void eventsUseRealElapsedTimeAndSnapshotsAreImmutable() {
        AtomicLong now = new AtomicLong(1000);
        BootProgress log = new BootProgress(now::get);
        log.status("Starting Linux…"); now.set(2325);
        assertTrue(log.console("[    0.000000] Linux version 6.12 private build path"));
        BootProgress.Snapshot before = log.snapshot();
        assertEquals(1325, before.elapsedMs);
        assertEquals(1325, before.events.get(2).elapsedMs);
        assertEquals("Starting Linux…", before.stage);
        assertEquals("Linux kernel started", before.events.get(2).message);
        try { before.events.clear(); fail("Snapshot was mutable"); } catch (UnsupportedOperationException expected) { }
        log.status("Opening editor…");
        assertEquals(3, before.events.size());
        assertEquals("Opening editor…", log.snapshot().stage);
        log.reset(); assertEquals(1, log.snapshot().events.size()); assertEquals(0, log.snapshot().elapsedMs);
    }
    @Test public void sensitiveAndUnrecognizedInputNeverAppearsInHistory() {
        BootProgress log = new BootProgress();
        for (String line : new String[]{"VSTAB_EDITOR_PASSWORD_B64=secret", "VSTAB_FILES_TOKEN_B64=secret",
                "Authorization: Bearer secret", "-----BEGIN OPENSSH PRIVATE KEY-----", "password=secret",
                "https://user:secret@host/path?token=secret", "/data/user/0/private/bootstrap.env",
                "VSTAB_MACHINE_REPORT {\"token\":\"secret\"}", "VSTAB_LINUX_ERROR {\"code\":\"secret\"}",
                "VSTAB_WARNING secret", "unrecognized guest noise"}) {
            assertFalse(line, log.console(line)); assertFalse(line, log.status(line));
        }
        assertEquals(1, log.snapshot().events.size());
        assertTrue(log.console("VSTAB_LINUX_READY {\"token\":\"secret\",\"privatePath\":\"/home/private\"}"));
        assertEquals("Android files, SSH and editor services are ready", log.snapshot().events.get(1).message);
    }
    @Test public void historyIsBoundedAndKernelFloodDoesNotHideUsefulSteps() {
        BootProgress log = new BootProgress();
        log.status("Starting Linux…");
        for (int i = 0; i < 1000; i++) log.console("[ 0.0] Linux version 6.12");
        assertEquals(3, log.snapshot().events.size());
        for (String stage : new String[]{"Preparing Linux…", "Setting up Linux…", "Creating your workspace…",
                "Connecting to Linux…", "Checking your workspace…", "Opening editor…", "Workspace ready"}) log.status(stage);
        assertEquals(BootProgress.HISTORY_LIMIT, log.snapshot().events.size());
        assertEquals("Workspace ready", log.snapshot().events.get(7).message);
    }
    @Test public void actualGuestMilestonesAreNormalizedWithoutPrivateDetails() {
        assertEquals("Linux filesystem mounted", BootProgress.consoleMessage("[ 1.234] VFS: Mounted root (ext4 filesystem) on device secret"));
        assertEquals("Starting Linux services", BootProgress.consoleMessage("[ 2.00] Run /private/init as init process"));
        assertEquals("Linux runtime prepared", BootProgress.consoleMessage("VSTAB_PLATFORM_READY {\"path\":\"private\"}"));
        assertNull(BootProgress.consoleMessage("user message contains VSTAB_PLATFORM_READY secret"));
        assertNull(BootProgress.consoleMessage("VSTAB_PLATFORM_READY " + new String(new char[16385])));
    }
}
