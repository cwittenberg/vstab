package app.vstab;

import org.json.JSONObject;
import org.junit.Test;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicBoolean;
import static org.junit.Assert.*;

/** Exercises the same broker authorization with real open files, without broad Android grants. */
public final class AndroidSharedStorageTest {
    private static JSONObject request(JSONObject root, String operation, String path) throws Exception {
        return new JSONObject().put("op", operation).put("root", root.getString("id"))
                .put("capability", root.getString("capability")).put("path", path);
    }
    private static void denied(int errno, RunnableWithException operation) throws Exception {
        try { operation.run(); fail("Storage operation unexpectedly succeeded"); }
        catch (AndroidFileBroker.Failure failure) { assertEquals(errno, failure.errno); }
    }
    private interface RunnableWithException { void run() throws Exception; }

    @Test public void noRootIsExposedWithoutCurrentPermission() throws Exception {
        Path path = Files.createTempDirectory("vstab-shared-denied-");
        AndroidFileBrokerTest.Disk disk = new AndroidFileBrokerTest.Disk(path);
        try (AndroidFileBroker broker = new AndroidFileBroker(null)) {
            denied(13, () -> broker.addRoot(AndroidSharedStorage.ROOT_ID, AndroidSharedStorage.MOUNT_PATH, false,
                    AndroidSharedStorage.guarded(disk, () -> false, () -> { })));
            assertEquals(0, broker.dispatch(new JSONObject().put("op", "roots")).getJSONArray("roots").length());
            assertEquals(0, disk.operations);
        } finally { Files.delete(path); }
    }
    @Test public void permissionLossBlocksExistingHandlesAndRevocationClosesThem() throws Exception {
        Path path = Files.createTempDirectory("vstab-shared-revoke-");
        Files.createDirectory(path.resolve("Download"));
        AndroidFileBrokerTest.Disk disk = new AndroidFileBrokerTest.Disk(path);
        AtomicBoolean permission = new AtomicBoolean(true), revoked = new AtomicBoolean();
        try (AndroidFileBroker broker = new AndroidFileBroker(null)) {
            JSONObject root = broker.addRoot(AndroidSharedStorage.ROOT_ID, AndroidSharedStorage.MOUNT_PATH, false,
                    AndroidSharedStorage.guarded(disk, permission::get, () -> revoked.set(true)));
            String handle = broker.dispatch(request(root, "open", "Download/proof.txt")
                    .put("read", true).put("write", true).put("create", true).put("exclusive", true)).getString("handle");
            broker.dispatch(request(root, "write", "").put("handle", handle).put("offset", 0).put("data", "c2hhcmVk"));
            assertEquals("shared", new String(Files.readAllBytes(path.resolve("Download/proof.txt")), java.nio.charset.StandardCharsets.UTF_8));
            permission.set(false);
            denied(13, () -> broker.dispatch(request(root, "read", "").put("handle", handle).put("offset", 0).put("size", 32)));
            assertTrue(revoked.get());
            // Production schedules this cleanup outside the operation's root lock.
            broker.revoke(AndroidSharedStorage.ROOT_ID);
            assertEquals(1, disk.closedFiles);
            assertEquals(0, broker.dispatch(new JSONObject().put("op", "roots")).getJSONArray("roots").length());
            denied(116, () -> broker.dispatch(request(root, "fstat", "").put("handle", handle)));
        } finally { Files.deleteIfExists(path.resolve("Download/proof.txt")); Files.delete(path.resolve("Download")); Files.delete(path); }
    }
    @Test public void privateAndroidTreesStayHiddenAndCannotBeOpenedOrRenamedInto() throws Exception {
        Path path = Files.createTempDirectory("vstab-shared-private-");
        Files.createDirectories(path.resolve("Android/data")); Files.createDirectories(path.resolve("Android/obb"));
        Files.createDirectories(path.resolve("Android/media")); Files.write(path.resolve("public.txt"), "public".getBytes(java.nio.charset.StandardCharsets.UTF_8));
        try (AndroidFileBroker broker = new AndroidFileBroker(null)) {
            JSONObject root = broker.addRoot(AndroidSharedStorage.ROOT_ID, AndroidSharedStorage.MOUNT_PATH, false,
                    AndroidSharedStorage.guarded(new AndroidFileBrokerTest.Disk(path), () -> true, () -> { }));
            var entries = broker.dispatch(request(root, "list", "Android")).getJSONArray("entries");
            assertEquals(1, entries.length()); assertEquals("media", entries.getJSONObject(0).getString("name"));
            denied(13, () -> broker.dispatch(request(root, "stat", "android/DATA/package/private")));
            denied(13, () -> broker.dispatch(request(root, "open", "Android/data/package/private")));
            denied(13, () -> broker.dispatch(request(root, "rename", "public.txt").put("to", "Android/obb/public.txt")));
            assertEquals("public", new String(Files.readAllBytes(path.resolve("public.txt")), java.nio.charset.StandardCharsets.UTF_8));
            assertFalse(root.getJSONObject("capabilities").getBoolean("permissions"));
        } finally {
            Files.delete(path.resolve("public.txt")); Files.delete(path.resolve("Android/data")); Files.delete(path.resolve("Android/obb"));
            Files.delete(path.resolve("Android/media")); Files.delete(path.resolve("Android")); Files.delete(path);
        }
    }
}
