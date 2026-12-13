package app.vstab;

import com.jcraft.jsch.SocketFactory;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/** Owns the carrier so cancellation can interrupt blocked SSH writes before channel cleanup. */
final class SshTransport implements SocketFactory, AutoCloseable {
    private final int connectTimeoutMs;
    private final AtomicBoolean closed = new AtomicBoolean();
    private final AtomicReference<Socket> socket = new AtomicReference<>();

    SshTransport(int connectTimeoutMs) { this.connectTimeoutMs = connectTimeoutMs; }

    @Override public Socket createSocket(String host, int port) throws IOException {
        if (closed.get()) throw new IOException("The SSH connection was cancelled.");
        Socket opened = new Socket();
        if (!socket.compareAndSet(null, opened)) {
            opened.close(); throw new IOException("The SSH transport already owns a socket.");
        }
        try {
            if (closed.get()) throw new IOException("The SSH connection was cancelled.");
            opened.connect(new InetSocketAddress(host, port), connectTimeoutMs);
            if (closed.get()) throw new IOException("The SSH connection was cancelled.");
            return opened;
        } catch (IOException error) {
            socket.compareAndSet(opened, null); opened.close(); throw error;
        }
    }

    @Override public InputStream getInputStream(Socket socket) throws IOException { return socket.getInputStream(); }
    @Override public OutputStream getOutputStream(Socket socket) throws IOException { return socket.getOutputStream(); }

    @Override public void close() {
        closed.set(true);
        Socket opened = socket.getAndSet(null);
        if (opened != null) try { opened.close(); } catch (IOException ignored) { }
    }
}
