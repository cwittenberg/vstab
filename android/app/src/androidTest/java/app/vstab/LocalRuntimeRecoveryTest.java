package app.vstab;

import android.content.Context;
import androidx.test.platform.app.InstrumentationRegistry;
import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.Session;
import org.junit.Test;
import java.io.ByteArrayOutputStream;
import java.lang.reflect.Field;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

/** Exercises recovery against the real, already configured Linux guest on an owned Android fixture. */
public final class LocalRuntimeRecoveryTest {
    @Test(timeout = 390000) public void lostControlSessionReconnectsWithoutRestartingLinuxOrReplacingTheEditor() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        LocalRuntimeManager manager = ((VstabApplication) context.getApplicationContext()).runtime();
        assertTrue("Configure the owned fixture's Linux environment first", manager.isConfigured());
        CountDownLatch booted = new CountDownLatch(1);
        AtomicInteger readyEvents = new AtomicInteger();
        AtomicReference<String> failure = new AtomicReference<>();
        LocalRuntimeManager.Observer observer = new LocalRuntimeManager.Observer() {
            @Override public void onLocalRuntimeStatus(String status) { }
            @Override public void onLocalRuntimeReady(ConnectionController.Ready ready) { readyEvents.incrementAndGet(); booted.countDown(); }
            @Override public void onLocalRuntimeFailure(String message) { failure.set(message); booted.countDown(); }
        };
        manager.start(); manager.observe(observer);
        try {
            assertTrue("Linux did not finish booting", booted.await(330, TimeUnit.SECONDS));
            assertNull("Linux failed to start: " + failure.get(), failure.get());
            ConnectionController.Ready workspace = manager.current(); assertNotNull(workspace);
            Session original = (Session) field(manager, "ssh");
            Object process = field(manager, "process");
            Object browser = field(manager, "browserBridge");
            SshPortForwards forwards = (SshPortForwards) field(manager, "forwards");
            SshPortForwards.Forward forwarded = forwards.forward("localhost", 22, 0);
            String bootId = command(original, "cat /proc/sys/kernel/random/boot_id");
            InstrumentationRegistry.getInstrumentation().waitForIdleSync();
            int beforeEvents = readyEvents.get();

            // A transport can disappear during suspend while the guest and its
            // editor are still alive. Repeating resume must coalesce the work.
            original.disconnect();
            manager.resume(); manager.resume(); manager.resume();
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(25);
            Session restored = null;
            while (System.nanoTime() < deadline) {
                Session candidate = (Session) field(manager, "ssh");
                if (candidate != null && candidate != original && candidate.isConnected()
                        && field(manager, "browserBridge") != null && field(manager, "forwards") != null) {
                    restored = candidate; break;
                }
                Thread.sleep(50);
            }
            assertNotNull("The lost Linux control transport was not restored", restored);
            assertSame("Recovery must retain the active editor session", workspace, manager.current());
            assertSame("Recovery must retain the running Linux process", process, field(manager, "process"));
            assertEquals("Recovery restarted Linux", bootId, command(restored, "cat /proc/sys/kernel/random/boot_id"));
            assertNotSame("The browser callbacks retained their stale session", browser, field(manager, "browserBridge"));
            assertSame("Port forwarding replaced its existing handles", forwards, field(manager, "forwards"));
            assertTrue("The existing port handle was lost", forwards.list().contains(forwarded));
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress(forwarded.localHost, forwarded.localPort), 5000);
                socket.setSoTimeout(5000);
                byte[] banner = new byte[4]; int offset = 0;
                while (offset < banner.length) { int read = socket.getInputStream().read(banner, offset, banner.length - offset); assertTrue(read > 0); offset += read; }
                assertEquals("SSH-", new String(banner, java.nio.charset.StandardCharsets.US_ASCII));
            } finally { forwards.close(forwarded.id, forwarded.connectionId); }
            InstrumentationRegistry.getInstrumentation().waitForIdleSync();
            assertEquals("Recovery must not reopen the workbench or discard unsaved editor state", beforeEvents, readyEvents.get());
            assertNull(failure.get());
            System.out.println("VSTAB_LOCAL_RUNTIME_RECOVERY {\"reconnected\":true,\"sameGuest\":true,\"sameEditorSession\":true,\"browserAndPortsRestored\":true}");
        } finally { manager.unobserve(observer); }
    }

    private static Object field(Object owner, String name) throws Exception {
        Field field = owner.getClass().getDeclaredField(name); field.setAccessible(true); return field.get(owner);
    }
    private static String command(Session session, String command) throws Exception {
        ChannelExec channel = (ChannelExec) session.openChannel("exec");
        channel.setCommand(command); channel.setInputStream(null);
        ByteArrayOutputStream output = new ByteArrayOutputStream(); channel.setOutputStream(output); channel.setErrStream(output);
        try {
            channel.connect(5000);
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
            while (!channel.isClosed() && System.nanoTime() < deadline) Thread.sleep(20);
            assertTrue("The guest command timed out", channel.isClosed());
            assertEquals("The guest command failed: " + output.toString("UTF-8"), 0, channel.getExitStatus());
            return output.toString("UTF-8").trim();
        } finally { channel.disconnect(); }
    }
}
