package app.vstab;

import org.junit.Test;

import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.junit.Assert.*;

public final class SshTransportTest {
    @Test public void cancellationInterruptsARealBlockedWriteWithoutWaitingForThePeer() throws Exception {
        ExecutorService worker = Executors.newSingleThreadExecutor();
        try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
             SshTransport transport = new SshTransport(1000)) {
            Socket socket = transport.createSocket("127.0.0.1", listener.getLocalPort());
            socket.setSendBufferSize(1024);
            try (Socket peer = listener.accept()) {
                peer.setReceiveBufferSize(1024);
                CountDownLatch writing = new CountDownLatch(1);
                Future<Boolean> interrupted = worker.submit(() -> {
                    byte[] data = new byte[1024 * 1024];
                    writing.countDown();
                    try {
                        for (int i = 0; i < 128; i++) socket.getOutputStream().write(data);
                        return false;
                    } catch (IOException cancelled) { return true; }
                });
                assertTrue(writing.await(1, TimeUnit.SECONDS));
                assertThrows(java.util.concurrent.TimeoutException.class, () -> interrupted.get(100, TimeUnit.MILLISECONDS));
                transport.close();
                assertTrue(interrupted.get(2, TimeUnit.SECONDS));
                assertTrue(socket.isClosed());
            }
        } finally { worker.shutdownNow(); }
    }

    @Test public void cancelledTransportCannotOpenALaterSocket() throws Exception {
        try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
             SshTransport transport = new SshTransport(1000)) {
            transport.close();
            assertThrows(IOException.class, () -> transport.createSocket("127.0.0.1", listener.getLocalPort()));
        }
    }
}
