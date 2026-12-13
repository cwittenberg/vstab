package app.vstab;

import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.Session;
import java.io.OutputStream;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;

/** A bounded round trip: isConnected alone cannot detect a suspended, stale transport. */
final class SshSessionHealth {
    private static final ScheduledExecutorService deadlines = Executors.newSingleThreadScheduledExecutor(task -> {
        Thread thread = new Thread(task, "vstab SSH health deadline"); thread.setDaemon(true); return thread;
    });
    private SshSessionHealth() { }

    static boolean check(Session session, int timeoutMs, BooleanSupplier current, Runnable abortTransport) throws InterruptedException {
        if (session == null || !session.isConnected() || !current.getAsBoolean()) return false;
        try { return probe((ChannelExec) session.openChannel("exec"), timeoutMs, current, abortTransport); }
        catch (InterruptedException interrupted) { throw interrupted; }
        catch (Exception unavailable) { return false; }
    }

    static boolean probe(ChannelExec channel, int timeoutMs, BooleanSupplier current) throws Exception {
        return probe(channel, timeoutMs, current, () -> { });
    }

    static boolean probe(ChannelExec channel, int timeoutMs, BooleanSupplier current, Runnable abortTransport) throws Exception {
        if (timeoutMs < 1) throw new IllegalArgumentException("The SSH health deadline must be positive.");
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        AtomicBoolean completed = new AtomicBoolean();
        ScheduledFuture<?> timeout = deadlines.schedule(() -> {
            // JSch's channel timeout cannot interrupt a write waiting behind
            // another SSH channel. Closing the carrier releases that lock too.
            if (completed.compareAndSet(false, true)) abortTransport.run();
        }, timeoutMs, TimeUnit.MILLISECONDS);
        boolean healthy = false;
        try {
            if (!current.getAsBoolean()) return false;
            channel.setCommand("true"); channel.setInputStream(null);
            OutputStream discard = new OutputStream() { @Override public void write(int value) { } };
            channel.setOutputStream(discard); channel.setErrStream(discard);
            channel.connect(timeoutMs);
            while (!channel.isClosed()) {
                if (!current.getAsBoolean() || System.nanoTime() >= deadline) return false;
                Thread.sleep(20);
            }
            healthy = current.getAsBoolean() && channel.getExitStatus() == 0 && System.nanoTime() < deadline
                    && completed.compareAndSet(false, true);
            return healthy;
        } finally {
            completed.set(true); timeout.cancel(false);
            if (!healthy) abortTransport.run();
            channel.disconnect();
        }
    }
}
