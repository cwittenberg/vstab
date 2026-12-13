package app.vstab;

import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.JSchException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;
import static org.junit.Assert.*;

public final class SshSessionHealthTest {
    private static class Probe extends ChannelExec {
        boolean closed, disconnected, failConnect;
        int exit, timeout;
        final CountDownLatch connected = new CountDownLatch(1);
        @Override public void connect(int timeoutMs) throws JSchException {
            timeout = timeoutMs; connected.countDown();
            if (failConnect) throw new JSchException("fixture transport disappeared");
        }
        @Override public boolean isClosed() { return closed; }
        @Override public int getExitStatus() { return exit; }
        @Override public void disconnect() { disconnected = true; }
    }

    @Test public void successfulRoundTripClosesItsTemporaryChannel() throws Exception {
        Probe probe = new Probe(); probe.closed = true;
        assertTrue(SshSessionHealth.probe(probe, 5000, () -> true));
        assertEquals(5000, probe.timeout); assertTrue(probe.disconnected);
        probe.exit = 1;
        assertFalse(SshSessionHealth.probe(probe, 5000, () -> true));
    }
    @Test public void stalledRoundTripIsBoundedAndCanBeRetried() throws Exception {
        Probe probe = new Probe(); long start = System.nanoTime();
        assertFalse(SshSessionHealth.probe(probe, 50, () -> true));
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 1000);
        assertTrue(probe.disconnected);
        Probe retry = new Probe(); retry.closed = true;
        assertTrue(SshSessionHealth.probe(retry, 5000, () -> true));
    }
    @Test public void changedRuntimeCancelsTheOutstandingProbe() throws Exception {
        Probe probe = new Probe(); AtomicBoolean current = new AtomicBoolean(true);
        Thread cancel = new Thread(() -> {
            try { assertTrue(probe.connected.await(1, TimeUnit.SECONDS)); }
            catch (InterruptedException error) { throw new AssertionError(error); }
            current.set(false);
        });
        cancel.start(); long start = System.nanoTime();
        assertFalse(SshSessionHealth.probe(probe, 5000, current::get)); cancel.join();
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 1000);
        assertTrue(probe.disconnected);
    }
    @Test public void failedOpenAndAlreadyCancelledProbesReleaseTheirChannel() throws Exception {
        Probe probe = new Probe(); probe.failConnect = true;
        assertThrows(JSchException.class, () -> SshSessionHealth.probe(probe, 100, () -> true));
        assertTrue(probe.disconnected);
        Probe cancelled = new Probe();
        assertFalse(SshSessionHealth.probe(cancelled, 100, () -> false));
        assertTrue(cancelled.disconnected); assertEquals(0, cancelled.timeout);
    }

    @Test public void deadlineAbortsTheCarrierWhenAChannelWriteCannotReturn() throws Exception {
        CountDownLatch carrierClosed = new CountDownLatch(1);
        Probe probe = new Probe() {
            @Override public void connect(int timeoutMs) throws JSchException {
                try {
                    if (!carrierClosed.await(5, TimeUnit.SECONDS)) throw new JSchException("The deadline failed to abort its carrier");
                } catch (InterruptedException error) { throw new JSchException("Interrupted", error); }
                throw new JSchException("Carrier closed");
            }
        };
        long start = System.nanoTime();
        assertThrows(JSchException.class, () -> SshSessionHealth.probe(probe, 50, () -> true, carrierClosed::countDown));
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 1000);
        assertTrue(probe.disconnected);
    }
}
