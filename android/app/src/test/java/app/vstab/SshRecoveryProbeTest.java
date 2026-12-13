package app.vstab;

import org.junit.Test;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.junit.Assert.*;

public final class SshRecoveryProbeTest {
    @Test public void healthyMustReachTheWorkspaceHealthRoute() throws Exception {
        ExecutorService worker = Executors.newSingleThreadExecutor();
        try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            Future<String> request = worker.submit(() -> {
                try (Socket peer = listener.accept()) {
                    BufferedReader input = new BufferedReader(new InputStreamReader(peer.getInputStream(), StandardCharsets.US_ASCII));
                    String line = input.readLine();
                    while (!input.readLine().isEmpty()) { }
                    peer.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".getBytes(StandardCharsets.US_ASCII));
                    return line;
                }
            });
            assertTrue(SshRecoveryProbe.healthy("http://127.0.0.1:" + listener.getLocalPort(), 1000));
            assertEquals("GET /healthz HTTP/1.1", request.get(2, TimeUnit.SECONDS));
        } finally { worker.shutdownNow(); }
    }

    @Test public void aListeningTunnelThatNeverReturnsDataIsUnhealthyAndBounded() throws Exception {
        ExecutorService worker = Executors.newSingleThreadExecutor();
        try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            Future<Boolean> probe = worker.submit(() -> SshRecoveryProbe.healthy("http://127.0.0.1:" + listener.getLocalPort(), 100));
            try (Socket peer = listener.accept()) {
                assertFalse(probe.get(2, TimeUnit.SECONDS));
            }
        } finally { worker.shutdownNow(); }
    }

    @Test public void aDeadForwardDoesNotPassAsHealthy() throws Exception {
        int port;
        try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) { port = listener.getLocalPort(); }
        assertFalse(SshRecoveryProbe.healthy("http://127.0.0.1:" + port, 100));
    }
}
