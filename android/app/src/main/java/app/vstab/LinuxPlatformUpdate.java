package app.vstab;

import android.content.Context;
import android.system.Os;

import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.Session;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.concurrent.TimeUnit;

/** Updates only the owned VM's first-party editor core, preserving its OS and home. */
final class LinuxPlatformUpdate {
    interface Checker { void check() throws Exception; }

    /** Prove the running core and platform revision before exposing the UI. */
    static void verify(Context context, Session session, JSONObject ready, File environment, Checker checker) throws Exception {
        JSONObject expected = new JSONObject(new String(asset(context, "linux-runtime/platform-update.json", 2 * 1024 * 1024), StandardCharsets.UTF_8));
        byte[] bootstrap = asset(context, expected.getString("bootstrapAsset"), 512 * 1024);
        if (!digest(bootstrap).equals(expected.getString("bootstrapSha256"))) throw new java.io.IOException("The Linux platform updater failed verification.");
        checker.check();
        JSONObject inspected = execute(session, bootstrap, "inspect", new JSONObject().put("expected", expected), checker);
        String status = inspected.getString("status");
        if ("current".equals(status)) {
            String target = expected.getString("editorCoreSha256");
            JSONObject capabilities = ready.optJSONObject("capabilities");
            if (!target.equals(ready.optString("editorCoreSha256")) || capabilities == null || !capabilities.optBoolean("localProcessHost")
                    || !inspected.getString("guestBuildId").equals(ready.optString("guestBuildId")))
                throw new java.io.IOException("The running Linux editor differs from its verified installation. Restart Linux to continue.");
            JSONObject receipt = new JSONObject().put("schema", 1).put("editorCoreSha256", target)
                    .put("guestBuildId", inspected.getString("guestBuildId"))
                    .put("baseGuestBuildId", inspected.getString("baseGuestBuildId"))
                    .put("platformManifestSha256", expected.getString("manifestSha256"));
            File pending = new File(environment, "platform-overlay.json.partial");
            Files.write(pending.toPath(), receipt.toString().getBytes(StandardCharsets.UTF_8));
            Os.chmod(pending.getAbsolutePath(), 0600);
            try (java.io.RandomAccessFile file = new java.io.RandomAccessFile(pending, "rw")) { file.getFD().sync(); }
            Files.move(pending.toPath(), new File(environment, "platform-overlay.json").toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            return;
        }
        throw new java.io.IOException("The Linux platform update did not activate: " + status + ". Its previous platform and workspace have been preserved.");
    }

    private static JSONObject execute(Session session, byte[] bootstrap, String action, JSONObject parameters, Checker checker) throws Exception {
        String call = "\nPromise.resolve(module.exports.cli(" + JSONObject.quote(action) + ", JSON.parse(" + JSONObject.quote(parameters.toString())
                + "))).then(value => process.stdout.write(JSON.stringify(value) + '\\n')).catch(error => { process.stderr.write(String(error.message).replace(/[^a-z0-9_:-]/gi, '_').slice(0, 200)); process.exitCode = 1; });\n";
        ByteArrayOutputStream script = new ByteArrayOutputStream(); script.write(bootstrap); script.write(call.getBytes(StandardCharsets.UTF_8));
        ChannelExec channel = (ChannelExec) session.openChannel("exec");
        channel.setCommand("sudo -n /opt/code-server/lib/node -");
        channel.setInputStream(new ByteArrayInputStream(script.toByteArray()));
        ByteArrayOutputStream errors = new ByteArrayOutputStream();
        channel.setErrStream(new OutputStream() {
            @Override public synchronized void write(int value) { if (errors.size() < 1024) errors.write(value); }
        });
        try {
            InputStream output = channel.getInputStream(); channel.connect(15000);
            ByteArrayOutputStream result = new ByteArrayOutputStream(); byte[] buffer = new byte[4096];
            long deadline = System.nanoTime() + TimeUnit.MINUTES.toNanos(3);
            while (true) {
                checker.check();
                while (output.available() > 0) {
                    int count = output.read(buffer); if (count < 0) break;
                    if (result.size() + count > 65536) throw new java.io.IOException("The Linux platform update response was too large.");
                    result.write(buffer, 0, count);
                }
                if (channel.isClosed() && output.available() == 0) break;
                if (System.nanoTime() > deadline) throw new java.io.IOException("The Linux platform update timed out. Its recovery journal has been preserved.");
                Thread.sleep(20);
            }
            if (channel.getExitStatus() != 0) {
                String code = new String(errors.toByteArray(), StandardCharsets.UTF_8).replaceAll("[^a-zA-Z0-9_:-]", "_");
                throw new java.io.IOException("The Linux platform update could not complete: " + code);
            }
            return new JSONObject(new String(result.toByteArray(), StandardCharsets.UTF_8));
        } finally { channel.disconnect(); }
    }

    private static byte[] asset(Context context, String name, int limit) throws Exception {
        if (!name.startsWith("linux-runtime/") || name.contains("..") || name.contains("\\")) throw new java.io.IOException("Invalid Linux platform asset.");
        try (InputStream input = context.getAssets().open(name)) {
            ByteArrayOutputStream output = new ByteArrayOutputStream(); byte[] buffer = new byte[8192]; int count;
            while ((count = input.read(buffer)) != -1) {
                if (output.size() + count > limit) throw new java.io.IOException("Linux platform metadata is too large.");
                output.write(buffer, 0, count);
            }
            return output.toByteArray();
        }
    }
    private static String digest(byte[] bytes) throws Exception { return hex(MessageDigest.getInstance("SHA-256").digest(bytes)); }
    private static String hex(byte[] bytes) { StringBuilder output = new StringBuilder(); for (byte value : bytes) output.append(String.format(java.util.Locale.ROOT, "%02x", value & 255)); return output.toString(); }
}
