package app.vstab;

import android.content.Context;
import androidx.test.platform.app.InstrumentationRegistry;
import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.Session;
import org.json.JSONObject;
import org.junit.Test;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

/** Run only on an owned Android fixture with shared-storage permission granted. */
public final class AndroidSharedStorageRuntimeTest {
    @Test(timeout = 370000) public void settingsGrantRestoresTerminalAccessWithoutAnEarlierConnectCommand() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertTrue("Grant Android shared-storage access on the owned fixture first", AndroidSharedStorage.isGranted(context));
        LocalRuntimeManager manager = ((VstabApplication) context.getApplicationContext()).runtime();
        assertTrue("The fixture must have an existing Linux environment", manager.isConfigured());
        // Reproduce a user granting access directly in Android Settings. The
        // internal Connect-command preference must not control restoration.
        AndroidSharedStorage.setEnabled(context, false);
        manager.stop();
        manager.start();
        CountDownLatch booted = new CountDownLatch(1);
        AtomicReference<ConnectionController.Ready> result = new AtomicReference<>();
        AtomicReference<String> failure = new AtomicReference<>();
        LocalRuntimeManager.Observer observer = new LocalRuntimeManager.Observer() {
            @Override public void onLocalRuntimeStatus(String status) { }
            @Override public void onLocalRuntimeReady(ConnectionController.Ready ready) { result.set(ready); booted.countDown(); }
            @Override public void onLocalRuntimeFailure(String message) { failure.set(message); booted.countDown(); }
        };
        manager.observe(observer);
        Session session = null;
        String marker = "vstab-storage-test-" + UUID.randomUUID();
        File fromAndroid = new File(AndroidSharedStorage.sharedRoot(), "Download/" + marker + "-android.txt");
        File fromTerminal = new File(AndroidSharedStorage.sharedRoot(), "Download/" + marker + "-terminal.txt");
        try {
            assertTrue("Linux did not finish booting", booted.await(330, TimeUnit.SECONDS));
            assertNull("Linux failed to start: " + failure.get(), failure.get());
            ConnectionController.Ready ready = result.get(); assertNotNull(ready);
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
            while (!manager.androidStorageStatus().getBoolean("mounted") && System.nanoTime() < deadline) Thread.sleep(100);
            assertTrue("Settings-granted Android storage was not restored", manager.androidStorageStatus().getBoolean("mounted"));
            assertTrue(AndroidSharedStorage.isEnabled(context));
            Files.write(fromAndroid.toPath(), marker.getBytes(StandardCharsets.UTF_8));
            JSONObject probe = manager.lastProbeForDiagnostics().getJSONObject("guest");
            JSONObject hostKey = probe.getJSONObject("sshHostKey");
            JSch client = new JSch();
            File identity = new File(context.getFilesDir(), "linux-environments/" + ready.environmentId + "/machine-key");
            client.addIdentity(identity.getAbsolutePath());
            String known = "[127.0.0.1]:" + ready.sshPort + " " + hostKey.getString("type") + " " + hostKey.getString("key") + "\n";
            client.setKnownHosts(new ByteArrayInputStream(known.getBytes(StandardCharsets.US_ASCII)));
            session = client.getSession(ready.user, "127.0.0.1", ready.sshPort);
            session.setConfig("StrictHostKeyChecking", "yes"); session.connect(10000);
            ChannelExec command = (ChannelExec) session.openChannel("exec");
            command.setCommand("cat /sdcard/Download/" + fromAndroid.getName()
                    + " && printf '%s' '" + marker + "' > /storage/emulated/0/Download/" + fromTerminal.getName()
                    + " && test -f /storage/self/primary/Download/" + fromTerminal.getName());
            command.setInputStream(null);
            ByteArrayOutputStream output = new ByteArrayOutputStream(); command.setOutputStream(output); command.setErrStream(output);
            try {
                command.connect(5000);
                deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                while (!command.isClosed() && System.nanoTime() < deadline) Thread.sleep(50);
                assertTrue("Terminal filesystem operation timed out", command.isClosed());
                assertEquals("Terminal filesystem operation failed: " + output.toString("UTF-8"), 0, command.getExitStatus());
                assertEquals(marker, output.toString("UTF-8"));
                assertEquals(marker, new String(Files.readAllBytes(fromTerminal.toPath()), StandardCharsets.UTF_8));
                System.out.println("VSTAB_ANDROID_STORAGE_RUNTIME {\"settingsGrantRestored\":true,\"sdcardRead\":true,\"storagePathWrite\":true,\"androidReadback\":true}");
            } finally { command.disconnect(); }
        } finally {
            if (session != null) session.disconnect();
            manager.unobserve(observer);
            Files.deleteIfExists(fromAndroid.toPath()); Files.deleteIfExists(fromTerminal.toPath());
        }
    }
}
