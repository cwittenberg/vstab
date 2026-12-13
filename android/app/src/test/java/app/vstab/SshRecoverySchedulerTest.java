package app.vstab;

import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.JSchException;
import org.junit.Test;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

public final class SshRecoverySchedulerTest {
    @Test(timeout = 7000) public void independentDeadlineFreesABlockedWorkerBeforeSerializingItsRepair() throws Exception {
        ExecutorService worker = Executors.newSingleThreadExecutor();
        try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
             SshTransport carrier = new SshTransport(1000);
             Socket socket = carrier.createSocket(listener.getInetAddress().getHostAddress(), listener.getLocalPort());
             Socket silentPeer = listener.accept();
             SshRecoveryScheduler recovery = new SshRecoveryScheduler(worker)) {
            socket.setSendBufferSize(1024); silentPeer.setReceiveBufferSize(1024);
            CountDownLatch writing = new CountDownLatch(1), released = new CountDownLatch(1), aborted = new CountDownLatch(1), repaired = new CountDownLatch(1);
            AtomicReference<Throwable> failure = new AtomicReference<>();
            worker.execute(() -> {
                writing.countDown();
                try { byte[] bytes = new byte[65536]; while (true) socket.getOutputStream().write(bytes); }
                catch (java.io.IOException expected) { }
                finally { released.countDown(); }
            });
            assertTrue(writing.await(1, TimeUnit.SECONDS));
            assertFalse("The fixture write must still be blocked before recovery", released.await(100, TimeUnit.MILLISECONDS));
            ChannelExec probe = new ChannelExec() {
                @Override public void connect(int timeoutMs) throws JSchException {
                    try { if (!aborted.await(5, TimeUnit.SECONDS)) throw new JSchException("The independent deadline did not run"); }
                    catch (InterruptedException error) { throw new JSchException("Interrupted", error); }
                    throw new JSchException("Carrier closed");
                }
                @Override public void disconnect() { }
            };
            recovery.resume(() -> true, () -> {
                try {
                    return SshSessionHealth.probe(probe, 50, () -> true,
                            () -> { carrier.close(); aborted.countDown(); });
                } catch (JSchException expected) { return false; }
            }, () -> {
                if (released.getCount() != 0) failure.set(new AssertionError("Repair ran concurrently with the old worker"));
                repaired.countDown();
            }, error -> { failure.set(error); repaired.countDown(); });
            assertTrue("The stale worker prevented the health deadline and repair", repaired.await(2, TimeUnit.SECONDS));
            assertEquals(0, aborted.getCount()); assertEquals(0, released.getCount()); assertNull(failure.get());
        } finally { worker.shutdownNow(); }
    }

    @Test(timeout = 4000) public void cancellationBeforeQueuedRepairPreventsResurrectionAndPermitsAnotherCheck() throws Exception {
        AtomicReference<Runnable> queued = new AtomicReference<>();
        CountDownLatch scheduled = new CountDownLatch(1), checkedAgain = new CountDownLatch(1);
        AtomicBoolean current = new AtomicBoolean(true), repaired = new AtomicBoolean();
        AtomicReference<Exception> failure = new AtomicReference<>();
        try (SshRecoveryScheduler recovery = new SshRecoveryScheduler(task -> { queued.set(task); scheduled.countDown(); })) {
            recovery.resume(current::get, () -> false, () -> repaired.set(true), failure::set);
            assertTrue(scheduled.await(1, TimeUnit.SECONDS));
            current.set(false); queued.get().run();
            assertFalse(repaired.get());
            current.set(true);
            recovery.resume(current::get, () -> { checkedAgain.countDown(); return true; }, () -> repaired.set(true), failure::set);
            assertTrue(checkedAgain.await(1, TimeUnit.SECONDS));
            assertFalse(repaired.get()); assertNull(failure.get());
        }
    }

    @Test(timeout = 4000) public void repeatedResumeCoalescesUntilTheQueuedRepairFinishes() throws Exception {
        AtomicReference<Runnable> queued = new AtomicReference<>(); CountDownLatch scheduled = new CountDownLatch(1);
        AtomicInteger probes = new AtomicInteger(), repairs = new AtomicInteger();
        AtomicReference<Exception> failure = new AtomicReference<>();
        try (SshRecoveryScheduler recovery = new SshRecoveryScheduler(task -> { queued.set(task); scheduled.countDown(); })) {
            recovery.resume(() -> true, () -> { probes.incrementAndGet(); return false; }, repairs::incrementAndGet, failure::set);
            assertTrue(scheduled.await(1, TimeUnit.SECONDS));
            for (int i = 0; i < 10; i++) recovery.resume(() -> true,
                    () -> { probes.incrementAndGet(); return false; }, repairs::incrementAndGet, failure::set);
            queued.get().run();
            assertEquals(1, probes.get()); assertEquals(1, repairs.get()); assertNull(failure.get());
        }
    }
}
