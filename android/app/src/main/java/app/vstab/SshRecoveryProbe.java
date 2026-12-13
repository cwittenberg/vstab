package app.vstab;

import java.net.HttpURLConnection;
import java.net.URL;

/** Probe through the actual workspace forward, rather than trusting SSH's cached connected flag. */
final class SshRecoveryProbe {
    static boolean healthy(String origin) {
        return healthy(origin, 5000);
    }

    static boolean healthy(String origin, int timeoutMs) {
        HttpURLConnection http = null;
        try {
            http = (HttpURLConnection) new URL(origin + "/healthz").openConnection();
            http.setConnectTimeout(timeoutMs); http.setReadTimeout(timeoutMs);
            http.setUseCaches(false); http.setInstanceFollowRedirects(false);
            return http.getResponseCode() == 200;
        } catch (Exception unavailable) { return false; }
        finally { if (http != null) http.disconnect(); }
    }
}
