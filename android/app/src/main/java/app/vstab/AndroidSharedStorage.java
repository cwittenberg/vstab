package app.vstab;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Environment;
import org.json.JSONObject;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;

/** Optional user-approved shared storage, using the same descriptor-scoped broker as app files. */
final class AndroidSharedStorage {
    static final String ROOT_ID = "android-shared";
    static final String MOUNT_PATH = "/mnt/android/shared";
    private static final String PREFERENCES = "android-shared-storage";
    private AndroidSharedStorage() { }

    static boolean isGranted(Context context) {
        if (Build.VERSION.SDK_INT >= 30) return Environment.isExternalStorageManager();
        return context.checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
                && context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
                && Environment.isExternalStorageLegacy();
    }
    static File sharedRoot() { return Environment.getExternalStorageDirectory(); }
    static boolean isEnabled(Context context) { return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getBoolean("enabled", false); }
    static void setEnabled(Context context, boolean enabled) throws IOException {
        if (!context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit().putBoolean("enabled", enabled).commit())
            throw new IOException("Android shared-storage access could not be remembered.");
    }
    static JSONObject status(Context context) throws Exception {
        boolean granted = isGranted(context);
        return new JSONObject().put("accessGranted", granted).put("granted", granted).put("enabled", isEnabled(context))
                .put("root", granted ? sharedRoot().getAbsolutePath() : JSONObject.NULL)
                .put("mountPath", MOUNT_PATH).put("downloadsPath", MOUNT_PATH + "/Download")
                .put("permissionType", Build.VERSION.SDK_INT >= 30 ? "all-files" : "legacy-storage");
    }
    static AndroidFileBroker.Store open(Context context, Runnable onRevoked) throws Exception {
        if (!isGranted(context)) throw new SecurityException("Allow Android shared-storage access first.");
        return guarded(AndroidBrokerStorage.directory(sharedRoot()), () -> isGranted(context), onRevoked);
    }

    // Kept separate from Android permission APIs so revocation and real broker/FD
    // behavior can be exercised without granting broad access on a test device.
    static AndroidFileBroker.Store guarded(AndroidFileBroker.Store delegate, BooleanSupplier granted, Runnable onRevoked) {
        return new GuardedStore(delegate, granted, onRevoked);
    }
    private static void sharedPath(String value) throws AndroidFileBroker.Failure {
        AndroidFileBroker.path(value);
        String[] parts = value.split("/");
        if (parts.length >= 2 && parts[0].equalsIgnoreCase("Android")
                && (parts[1].equalsIgnoreCase("data") || parts[1].equalsIgnoreCase("obb") || parts[1].equalsIgnoreCase("sandbox")))
            throw new AndroidFileBroker.Failure(13, "Private Android application storage is unavailable.");
    }
    private static final class GuardedStore implements AndroidFileBroker.Store {
        private final AndroidFileBroker.Store delegate;
        private final BooleanSupplier granted;
        private final Runnable onRevoked;
        private final AtomicBoolean revoked = new AtomicBoolean();
        private volatile boolean closed;
        GuardedStore(AndroidFileBroker.Store delegate, BooleanSupplier granted, Runnable onRevoked) {
            this.delegate = delegate; this.granted = granted; this.onRevoked = onRevoked;
        }
        @Override public void checkAccess(boolean write) throws Exception {
            if (closed) throw new AndroidFileBroker.Failure(116, "Android shared storage is no longer available.");
            if (!granted.getAsBoolean()) {
                // Broker authorization invokes this before taking its root lock;
                // revocation closes every open handle as well as the root FD.
                if (revoked.compareAndSet(false, true)) onRevoked.run();
                throw new AndroidFileBroker.Failure(13, "Android shared-storage permission was removed.");
            }
            delegate.checkAccess(write);
        }
        @Override public JSONObject capabilities() throws Exception {
            return delegate.capabilities().put("permissions", false).put("symlinks", false);
        }
        @Override public AndroidFileBroker.Entry stat(String path) throws Exception { sharedPath(path); return delegate.stat(path); }
        @Override public List<AndroidFileBroker.Entry> list(String path) throws Exception {
            sharedPath(path); List<AndroidFileBroker.Entry> result = new ArrayList<>();
            for (AndroidFileBroker.Entry entry : delegate.list(path)) {
                try { sharedPath(path.isEmpty() ? entry.name : path + "/" + entry.name); result.add(entry); }
                catch (AndroidFileBroker.Failure denied) { if (denied.errno != 13) throw denied; }
            }
            return result;
        }
        @Override public AndroidFileBroker.FileHandle open(String path, boolean read, boolean write, boolean create, boolean exclusive, boolean truncate, int mode) throws Exception {
            sharedPath(path); return delegate.open(path, read, write, create, exclusive, truncate, mode);
        }
        @Override public void mkdir(String path, int mode) throws Exception { sharedPath(path); delegate.mkdir(path, mode); }
        @Override public void delete(String path, boolean directory) throws Exception { sharedPath(path); delegate.delete(path, directory); }
        @Override public void rename(String from, String to, boolean noReplace) throws Exception { sharedPath(from); sharedPath(to); delegate.rename(from, to, noReplace); }
        @Override public void chmod(String path, int mode) throws Exception { sharedPath(path); delegate.chmod(path, mode); }
        @Override public void setTimes(String path, long access, long modified) throws Exception { sharedPath(path); delegate.setTimes(path, access, modified); }
        @Override public long available() { return delegate.available(); }
        @Override public void cancel() { delegate.cancel(); }
        @Override public void close() throws IOException { closed = true; delegate.close(); }
    }
}
