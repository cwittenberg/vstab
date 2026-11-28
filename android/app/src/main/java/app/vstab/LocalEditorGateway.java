package app.vstab;

import android.net.LocalSocket;
import android.net.LocalSocketAddress;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.atomic.AtomicBoolean;

/** Owns the authenticated browser origin independently of the backend transport. */
final class LocalEditorGateway implements Closeable {
    static final String COOKIE = "vstab-native-gateway";
    private static final int MAX_CONNECTIONS = 24;
    private final ServerSocket listener;
    private final String secret;
    private final int handshakeTimeoutMs;
    private final int httpIdleTimeoutMs;
    private final Semaphore slots = new Semaphore(MAX_CONNECTIONS);
    private final Set<Relay> active = ConcurrentHashMap.newKeySet();
    private final ExecutorService workers = Executors.newCachedThreadPool(task -> {
        Thread thread = new Thread(null, task, "vstab local editor relay", 256 * 1024);
        thread.setDaemon(true); return thread;
    });
    private final AtomicBoolean closed = new AtomicBoolean();
    private volatile String backend;
    private volatile int backendTcpPort;

    LocalEditorGateway(int preferredPort, String secret) throws IOException {
        this(preferredPort, secret, 10000, 120000);
    }

    LocalEditorGateway(int preferredPort, String secret, int handshakeTimeoutMs, int httpIdleTimeoutMs) throws IOException {
        if (handshakeTimeoutMs < 1 || httpIdleTimeoutMs < 1) throw new IllegalArgumentException("Timeouts must be positive.");
        this.secret = secret;
        this.handshakeTimeoutMs = handshakeTimeoutMs;
        this.httpIdleTimeoutMs = httpIdleTimeoutMs;
        ServerSocket chosen = new ServerSocket();
        try { chosen.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), preferredPort), MAX_CONNECTIONS); }
        catch (IOException occupied) {
            chosen.close();
            if (preferredPort == 0) throw occupied;
            chosen = new ServerSocket();
            chosen.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), MAX_CONNECTIONS);
        }
        listener = chosen;
        Thread acceptor = new Thread(this::accept, "vstab local editor listener");
        acceptor.setDaemon(true); acceptor.start();
    }

    int port() { return listener.getLocalPort(); }
    synchronized void selectBackend(String socketPath) { backendTcpPort = 0; backend = socketPath; }
    synchronized void selectLoopbackBackend(int port) {
        if (port < 1 || port > 65535) throw new IllegalArgumentException("Invalid backend port.");
        backend = null; backendTcpPort = port;
    }
    void withdrawBackend() { backend = null; backendTcpPort = 0; for (Relay relay : active) relay.close(); }
    String cookie() { return COOKIE + "=" + secret + "; Path=/; HttpOnly; SameSite=Strict"; }
    String requestCookie() { return COOKIE + "=" + secret; }

    private void accept() {
        while (!closed.get()) {
            try {
                Socket client = listener.accept();
                if (!slots.tryAcquire()) { reject(client, 503, "Service Unavailable"); continue; }
                Relay relay = new Relay(client);
                active.add(relay);
                try { workers.execute(relay::run); }
                catch (java.util.concurrent.RejectedExecutionException ending) { relay.close(); }
            } catch (IOException error) { if (!closed.get()) close(); }
        }
    }

    private final class Relay implements Closeable {
        private final Socket client;
        private final AtomicBoolean ended = new AtomicBoolean();
        private volatile LocalSocket target;
        private volatile Socket tcpTarget;
        Relay(Socket client) { this.client = client; }

        void run() {
            try {
                client.setTcpNoDelay(true);
                client.setSoTimeout(handshakeTimeoutMs);
                byte[] header = readHeader(client.getInputStream());
                if (!authenticated(header)) { reject(client, 403, "Forbidden"); return; }
                boolean websocket = websocketRequest(header);
                String destination = backend;
                int tcpPort = backendTcpPort;
                if (destination == null && tcpPort == 0) { reject(client, 503, "Service Unavailable"); return; }
                final InputStream response;
                final OutputStream request;
                if (tcpPort != 0) {
                    tcpTarget = new Socket();
                    tcpTarget.connect(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), tcpPort), handshakeTimeoutMs);
                    tcpTarget.setTcpNoDelay(true); tcpTarget.setSoTimeout(websocket ? handshakeTimeoutMs : httpIdleTimeoutMs);
                    response = tcpTarget.getInputStream(); request = tcpTarget.getOutputStream();
                } else {
                    target = new LocalSocket();
                    target.connect(new LocalSocketAddress(destination, LocalSocketAddress.Namespace.FILESYSTEM));
                    target.setSoTimeout(websocket ? handshakeTimeoutMs : httpIdleTimeoutMs);
                    response = target.getInputStream(); request = target.getOutputStream();
                }
                client.setSoTimeout(httpIdleTimeoutMs);
                request.write(header);
                request.flush();
                if (websocket) {
                    // An idle upgraded connection is normal. Keep the handshake bounded,
                    // then remove HTTP read deadlines only after the backend accepts it.
                    byte[] responseHeader = readHeader(response);
                    int timeout = websocketResponse(responseHeader) ? 0 : httpIdleTimeoutMs;
                    client.setSoTimeout(timeout);
                    if (tcpTarget != null) tcpTarget.setSoTimeout(timeout);
                    else target.setSoTimeout(timeout);
                    client.getOutputStream().write(responseHeader);
                    client.getOutputStream().flush();
                }
                workers.execute(() -> {
                    try { pump(response, client.getOutputStream()); }
                    catch (IOException ignored) { }
                    finally { close(); }
                });
                pump(client.getInputStream(), request);
            } catch (IOException error) {
                if (!ended.get()) reject(client, 503, "Service Unavailable");
            } finally { close(); }
        }

        @Override public void close() {
            if (!ended.compareAndSet(false, true)) return;
            try { client.close(); } catch (IOException ignored) { }
            if (target != null) try { target.close(); } catch (IOException ignored) { }
            if (tcpTarget != null) try { tcpTarget.close(); } catch (IOException ignored) { }
            active.remove(this); slots.release();
        }
    }

    private boolean authenticated(byte[] header) {
        String text = new String(header, StandardCharsets.ISO_8859_1);
        for (String line : text.split("\r\n")) {
            int colon = line.indexOf(':');
            if (colon < 1 || !line.substring(0, colon).equalsIgnoreCase("cookie")) continue;
            for (String cookie : line.substring(colon + 1).split(";")) {
                String trimmed = cookie.trim();
                int equals = trimmed.indexOf('=');
                if (equals > 0 && trimmed.substring(0, equals).equals(COOKIE)) {
                    return MessageDigest.isEqual(trimmed.substring(equals + 1).getBytes(StandardCharsets.US_ASCII), secret.getBytes(StandardCharsets.US_ASCII));
                }
            }
        }
        return false;
    }

    private static boolean websocketRequest(byte[] header) {
        String first = new String(header, StandardCharsets.ISO_8859_1).split("\r\n", 2)[0];
        return first.matches("GET [^ \\r\\n]+ HTTP/1\\.1")
                && headerToken(header, "Connection", "upgrade") && headerToken(header, "Upgrade", "websocket");
    }

    private static boolean websocketResponse(byte[] header) {
        String first = new String(header, StandardCharsets.ISO_8859_1).split("\r\n", 2)[0];
        return first.matches("HTTP/1\\.1 101(?: .*)?")
                && headerToken(header, "Connection", "upgrade") && headerToken(header, "Upgrade", "websocket");
    }

    private static boolean headerToken(byte[] header, String name, String token) {
        for (String line : new String(header, StandardCharsets.ISO_8859_1).split("\r\n")) {
            int colon = line.indexOf(':');
            if (colon < 1 || !line.substring(0, colon).equalsIgnoreCase(name)) continue;
            for (String value : line.substring(colon + 1).split(","))
                if (value.trim().equalsIgnoreCase(token)) return true;
        }
        return false;
    }

    private static byte[] readHeader(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        int sequence = 0;
        while (bytes.size() < 65536) {
            int value = input.read();
            if (value < 0) throw new IOException("Incomplete request");
            bytes.write(value);
            if (value == (sequence == 0 || sequence == 2 ? '\r' : '\n')) sequence++;
            else sequence = value == '\r' ? 1 : 0;
            if (sequence == 4) return bytes.toByteArray();
        }
        throw new IOException("Request header too large");
    }

    private static void pump(InputStream input, OutputStream output) throws IOException {
        byte[] buffer = new byte[32768]; int count;
        while ((count = input.read(buffer)) != -1) { output.write(buffer, 0, count); output.flush(); }
    }

    private static void reject(Socket client, int status, String reason) {
        try { client.getOutputStream().write(("HTTP/1.1 " + status + " " + reason + "\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII)); }
        catch (IOException ignored) { }
        try { client.close(); } catch (IOException ignored) { }
    }

    @Override public void close() {
        if (!closed.compareAndSet(false, true)) return;
        backend = null;
        backendTcpPort = 0;
        try { listener.close(); } catch (IOException ignored) { }
        for (Relay relay : active) relay.close();
        workers.shutdownNow();
    }
}
