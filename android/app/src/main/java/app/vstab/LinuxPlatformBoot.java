package app.vstab;

import android.content.Context;
import android.system.Os;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.Map;

/** Verified first-party boot files, independent of the persistent guest OS disk. */
final class LinuxPlatformBoot {
    interface Checker { void check() throws Exception; }
    static final String COMMAND = "/bin/busybox mkdir -p /mnt/vstab-boot; /bin/busybox mount -t 9p -o trans=virtio,version=9p2000.L,ro vstab-bootstrap /mnt/vstab-boot || exit 1; exec /bin/busybox sh /mnt/vstab-boot/platform-init";
    final JSONObject manifest;
    final Map<String, File> files = new LinkedHashMap<>();
    final Map<String, String> hashes = new LinkedHashMap<>();

    private LinuxPlatformBoot(JSONObject manifest) { this.manifest = manifest; }

    static LinuxPlatformBoot prepare(Context context, File bootstrap, Checker checker) throws Exception {
        byte[] raw;
        try (InputStream input = context.getAssets().open("linux-runtime/platform-update.json")) {
            ByteArrayOutputStream output = new ByteArrayOutputStream(); byte[] buffer = new byte[8192]; int count;
            while ((count = input.read(buffer)) != -1) {
                checker.check();
                if (output.size() + count > 2 * 1024 * 1024) throw new java.io.IOException("Linux platform metadata is too large.");
                output.write(buffer, 0, count);
            }
            raw = output.toByteArray();
        }
        JSONObject manifest = new JSONObject(new String(raw, StandardCharsets.UTF_8));
        if (manifest.getInt("schema") != 1) throw new java.io.IOException("Unsupported Linux platform metadata.");
        LinuxPlatformBoot result = new LinuxPlatformBoot(manifest);
        result.add(context, bootstrap, "platform-init", "platform-init", manifest.getString("initAsset"), manifest.getString("initSha256"), checker);
        result.add(context, bootstrap, "platform-updater", "platform-update.cjs", manifest.getString("bootstrapAsset"), manifest.getString("bootstrapSha256"), checker);
        result.add(context, bootstrap, "platform-archive", "platform-update.tar.gz", manifest.getString("archiveAsset"), manifest.getString("archiveSha256"), checker);
        File descriptor = new File(bootstrap, "platform-update.json");
        File partial = new File(bootstrap, "platform-update.json.partial");
        try (FileOutputStream output = new FileOutputStream(partial)) { output.write(raw); output.getFD().sync(); }
        Os.chmod(partial.getAbsolutePath(), 0600);
        Files.move(partial.toPath(), descriptor.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        result.files.put("platform-manifest", descriptor); result.hashes.put("platform-manifest", digest(raw));
        return result;
    }

    private void add(Context context, File directory, String id, String filename, String asset, String hash, Checker checker) throws Exception {
        if (!asset.startsWith("linux-runtime/") || asset.contains("..") || asset.contains("\\") || !hash.matches("[a-f0-9]{64}"))
            throw new java.io.IOException("Invalid Linux platform asset.");
        File destination = new File(directory, filename);
        if (!destination.isFile() || !digest(destination, checker).equals(hash)) {
            File partial = new File(directory, filename + ".partial");
            MessageDigest actual = MessageDigest.getInstance("SHA-256");
            try (InputStream input = context.getAssets().open(asset); FileOutputStream output = new FileOutputStream(partial)) {
                byte[] buffer = new byte[65536]; int count;
                while ((count = input.read(buffer)) != -1) { checker.check(); output.write(buffer, 0, count); actual.update(buffer, 0, count); }
                output.getFD().sync();
            }
            if (!hex(actual.digest()).equals(hash)) { Files.deleteIfExists(partial.toPath()); throw new java.io.IOException("The Linux platform payload failed verification."); }
            Os.chmod(partial.getAbsolutePath(), 0600);
            Files.move(partial.toPath(), destination.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        }
        files.put(id, destination); hashes.put(id, hash);
    }

    static String kernelArguments(String base) throws java.io.IOException {
        if (base == null || base.isEmpty() || base.indexOf('\n') >= 0 || base.indexOf('\r') >= 0 || base.indexOf('\0') >= 0
                || java.util.Arrays.asList(base.split("\\s+")).contains("--"))
            throw new java.io.IOException("Invalid Linux base kernel arguments.");
        return base + " init=/bin/busybox -- sh -c \"" + COMMAND + "\"";
    }
    private static String digest(File file, Checker checker) throws Exception {
        MessageDigest hash = MessageDigest.getInstance("SHA-256");
        try (InputStream input = Files.newInputStream(file.toPath())) {
            byte[] bytes = new byte[65536]; int count;
            while ((count = input.read(bytes)) != -1) { checker.check(); hash.update(bytes, 0, count); }
        }
        return hex(hash.digest());
    }
    private static String digest(byte[] bytes) throws Exception { return hex(MessageDigest.getInstance("SHA-256").digest(bytes)); }
    private static String hex(byte[] bytes) { StringBuilder out = new StringBuilder(); for (byte value : bytes) out.append(String.format(java.util.Locale.ROOT, "%02x", value & 255)); return out.toString(); }
}
