package app.vstab;

import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** Probes independently so a stale transport cannot block the worker that repairs it. */
final class SshRecoveryScheduler implements AutoCloseable {
    interface Probe { boolean healthy() throws Exception; }
    interface Repair { void run() throws Exception; }
    private final Executor worker;
    private final ExecutorService checks = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "vstab Linux connection check"); thread.setDaemon(true); return thread;
    });
    private final AtomicBoolean queued = new AtomicBoolean();

    SshRecoveryScheduler(Executor worker) { this.worker = worker; }

    void resume(BooleanSupplier current, Probe probe, Repair repair, Consumer<Exception> failure) {
        if (!queued.compareAndSet(false, true)) return;
        try {
            checks.execute(() -> {
                boolean handedOff = false;
                try {
                    if (!current.getAsBoolean() || probe.healthy() || !current.getAsBoolean()) return;
                    worker.execute(() -> {
                        try { if (current.getAsBoolean()) repair.run(); }
                        catch (Exception error) { if (current.getAsBoolean()) failure.accept(error); }
                        finally { queued.set(false); }
                    });
                    handedOff = true;
                } catch (Exception error) { if (current.getAsBoolean()) failure.accept(error); }
                finally { if (!handedOff) queued.set(false); }
            });
        } catch (RuntimeException error) {
            queued.set(false); if (current.getAsBoolean()) failure.accept(error);
        }
    }

    @Override public void close() { checks.shutdownNow(); }
}
