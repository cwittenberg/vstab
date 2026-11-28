package app.vstab;

import static org.junit.Assert.*;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import org.junit.Test;

public final class LocalEditorGatewayTest {
    private static final int HANDSHAKE_MS = 500;
    private static final int HTTP_IDLE_MS = 180;
    private static final String HTTP = "GET /healthz HTTP/1.1\r\nHost: localhost\r\n";
    private static final String WS = "GET /websocket HTTP/1.1\r\nHost: localhost\r\n"
            + "Connection: keep-alive, UpGrAdE\r\nUpgrade: WebSocket\r\n"
            + "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
    private static final String SWITCH = "HTTP/1.1 101 Switching Protocols\r\n"
            + "Connection: keep-alive, Upgrade\r\nUpgrade: websocket\r\n"
            + "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n";
    private static final String OK = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n";

    private static final class Fixture implements AutoCloseable {
        final ServerSocket server = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"));
        final LocalEditorGateway gateway = new LocalEditorGateway(0, "test-secret", HANDSHAKE_MS, HTTP_IDLE_MS);
        Socket browser, backend;

        Fixture() throws Exception { server.setSoTimeout(2000); gateway.selectLoopbackBackend(server.getLocalPort()); }
        void request(String request, boolean auth) throws Exception {
            browser = new Socket("127.0.0.1", gateway.port()); browser.setSoTimeout(2000);
            write(browser, request + (auth ? "Cookie: " + gateway.requestCookie() + "\r\n" : "") + "\r\n");
        }
        void accept() throws Exception { backend = server.accept(); backend.setSoTimeout(2000); readHeader(backend.getInputStream()); }
        void connect(String request, String response) throws Exception {
            request(request, true); accept(); write(backend, response);
            assertEquals("Response header must be forwarded exactly once", response, readHeader(browser.getInputStream()));
        }
        @Override public void close() throws Exception {
            gateway.close(); if (browser != null) browser.close(); if (backend != null) backend.close(); server.close();
        }
    }

    private static void write(Socket socket, String text) throws Exception {
        socket.getOutputStream().write(text.getBytes(StandardCharsets.ISO_8859_1)); socket.getOutputStream().flush();
    }
    private static String readHeader(InputStream input) throws Exception {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        int sequence = 0;
        while (output.size() < 65536) {
            int value = input.read(); if (value < 0) throw new AssertionError("Header ended early"); output.write(value);
            if (value == (sequence == 0 || sequence == 2 ? '\r' : '\n')) sequence++; else sequence = value == '\r' ? 1 : 0;
            if (sequence == 4) return output.toString(StandardCharsets.ISO_8859_1.name());
        }
        throw new AssertionError("Oversized header");
    }

    private static void reachesEof(Socket socket) throws Exception {
        // The old relay may append its 503 timeout response after an HTTP header.
        // Here the invariant is a bounded connection lifetime, independent of that race.
        assertTrue(socket.getInputStream().readAllBytes().length < 1024);
    }

    @Test public void actualUpgradeSurvivesIdleThenRelaysBothDirectionsUntilRealEof() throws Exception {
        try (Fixture fixture = new Fixture()) {
            fixture.connect(WS, SWITCH);
            Thread.sleep(HTTP_IDLE_MS * 3L);
            byte[] clientFrame = {(byte) 0x81, (byte) 0x81, 1, 2, 3, 4, (byte) ('x' ^ 1)};
            fixture.browser.getOutputStream().write(clientFrame); fixture.browser.getOutputStream().flush();
            assertArrayEquals("Idle upgrade lost browser-to-backend traffic", clientFrame,
                    fixture.backend.getInputStream().readNBytes(clientFrame.length));
            byte[] backendFrame = {(byte) 0x81, 1, 'y'};
            fixture.backend.getOutputStream().write(backendFrame); fixture.backend.getOutputStream().flush();
            assertArrayEquals("Idle upgrade lost backend-to-browser traffic", backendFrame,
                    fixture.browser.getInputStream().readNBytes(backendFrame.length));
            fixture.backend.close(); assertEquals("Real backend EOF must close the relay", -1, fixture.browser.getInputStream().read());
        }
    }

    @Test public void backendWithdrawalClosesIdleUpgradeAndRejectsFurtherRequests() throws Exception {
        try (Fixture fixture = new Fixture()) {
            fixture.connect(WS, SWITCH); fixture.gateway.withdrawBackend();
            assertEquals(-1, fixture.browser.getInputStream().read()); assertEquals(-1, fixture.backend.getInputStream().read());
            try (Socket browser = new Socket("127.0.0.1", fixture.gateway.port())) {
                browser.setSoTimeout(2000); write(browser, HTTP + "Cookie: " + fixture.gateway.requestCookie() + "\r\n\r\n");
                assertTrue(readHeader(browser.getInputStream()).startsWith("HTTP/1.1 503 "));
            }
        }
    }

    @Test public void ordinaryHttpStillExpiresWhenIdle() throws Exception {
        try (Fixture fixture = new Fixture()) {
            fixture.connect(HTTP, OK); reachesEof(fixture.browser); reachesEof(fixture.backend);
        }
    }

    @Test public void deniedOrMalformedUpgradeResponsesStillExpire() throws Exception {
        for (String response : new String[] {OK, SWITCH.replace("keep-alive, Upgrade", "not-upgrade"),
                SWITCH.replace("Upgrade: websocket", "Upgrade: not-websocket")}) {
            try (Fixture fixture = new Fixture()) {
                fixture.connect(WS, response); reachesEof(fixture.browser);
            }
        }
    }

    @Test public void responseCannotUpgradeAnOrdinaryOrMalformedRequest() throws Exception {
        for (String request : new String[] {HTTP, WS.replace("keep-alive, UpGrAdE", "not-upgrade"),
                WS.replace("Upgrade: WebSocket", "Upgrade: not-websocket")}) {
            try (Fixture fixture = new Fixture()) {
                fixture.connect(request, SWITCH); reachesEof(fixture.browser);
            }
        }
    }

    @Test public void upgradeResponseHandshakeIsBounded() throws Exception {
        try (Fixture fixture = new Fixture()) {
            fixture.request(WS, true); fixture.accept();
            assertTrue(readHeader(fixture.browser.getInputStream()).startsWith("HTTP/1.1 503 "));
            assertEquals(-1, fixture.backend.getInputStream().read());
        }
    }

    @Test public void authenticationAndInitialRequestBoundsStillApply() throws Exception {
        try (Fixture fixture = new Fixture()) {
            fixture.request(WS, false); assertTrue(readHeader(fixture.browser.getInputStream()).startsWith("HTTP/1.1 403 "));
            try (Socket incomplete = new Socket("127.0.0.1", fixture.gateway.port())) {
                incomplete.setSoTimeout(2000); write(incomplete, "GET / HTTP/1.1\r\n");
                assertTrue(readHeader(incomplete.getInputStream()).startsWith("HTTP/1.1 503 "));
            }
            fixture.server.setSoTimeout(100);
            try { fixture.server.accept().close(); fail("Unauthenticated or incomplete requests reached the backend"); }
            catch (SocketTimeoutException expected) { }
        }
    }
}
