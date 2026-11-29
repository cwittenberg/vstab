package app.vstab;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.function.LongSupplier;
import java.util.regex.Pattern;

/** Small, replayable boot history. Console input is classified, never displayed verbatim. */
final class BootProgress {
    static final int HISTORY_LIMIT = 8;
    private static final Pattern KERNEL_TIME = Pattern.compile("^\\[\\s*\\d+(?:\\.\\d+)?\\]\\s*");
    private final LongSupplier clock;
    private final ArrayDeque<Event> events = new ArrayDeque<>();
    private long started;
    private String stage = "Preparing Linux…";

    static final class Event {
        public final long elapsedMs;
        public final String stage;
        public final String message;
        Event(long elapsedMs, String stage, String message) {
            this.elapsedMs = elapsedMs; this.stage = stage; this.message = message;
        }
    }
    static final class Snapshot {
        public final long elapsedMs;
        public final String stage;
        public final List<Event> events;
        Snapshot(long elapsedMs, String stage, List<Event> events) {
            this.elapsedMs = elapsedMs; this.stage = stage;
            this.events = Collections.unmodifiableList(events);
        }
    }
    BootProgress() { this(() -> System.nanoTime() / 1_000_000L); }
    BootProgress(LongSupplier clock) { this.clock = clock; reset(); }
    synchronized void reset() { started = clock.getAsLong(); events.clear(); stage = "Preparing Linux…"; append(stage); }
    synchronized Snapshot snapshot() { return new Snapshot(elapsed(), stage, new ArrayList<>(events)); }
    synchronized boolean status(String message) {
        // Only app-authored literal stages reach this method. Paths and exception
        // text belong to the separate error flow, never to the live boot log.
        String safe = safeStatus(message);
        if (safe == null) return false;
        stage = safe;
        return append(safe);
    }
    synchronized boolean console(String raw) {
        String safe = consoleMessage(raw);
        return safe != null && append(safe);
    }
    private long elapsed() { return Math.max(0L, clock.getAsLong() - started); }
    private boolean append(String message) {
        for (Event event : events) if (event.message.equals(message)) return false;
        if (events.size() == HISTORY_LIMIT) events.removeFirst();
        events.addLast(new Event(elapsed(), stage, message)); return true;
    }
    private static String safeStatus(String message) {
        if (message == null) return null;
        switch (message) {
            case "Preparing Linux…": case "Setting up Linux…": case "Creating your workspace…":
            case "Starting Linux…": case "Connecting to Linux…": case "Checking your workspace…":
            case "Opening editor…": case "Workspace ready": case "The Linux environment is stopped.":
            case "Linux could not start.":
                return message;
            default: return null;
        }
    }
    static String consoleMessage(String raw) {
        if (raw == null || raw.length() > 16384) return null;
        // Match a small vocabulary and return constants. No arbitrary text,
        // environment value, URL, private path or structured report is retained.
        String line = KERNEL_TIME.matcher(raw.trim()).replaceFirst("");
        if (line.startsWith("Linux version ") || line.startsWith("Booting Linux on physical CPU")) return "Linux kernel started";
        if (line.startsWith("VFS: Mounted root ")) return "Linux filesystem mounted";
        if (line.startsWith("Run ") && line.endsWith(" as init process")) return "Starting Linux services";
        if (line.startsWith("VSTAB_PLATFORM_READY ")) return "Linux runtime prepared";
        if (line.startsWith("VSTAB_LINUX_READY ")) return "Android files, SSH and editor services are ready";
        if (line.equals("Starting the shared Linux guest through Termux.")) return "Starting Linux through Termux";
        if (line.equals("Using the saved Termux Linux runtime and its paired kernel to preserve your environment.")) return "Using your saved Linux environment";
        return null;
    }
}
