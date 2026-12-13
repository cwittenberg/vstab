package app.vstab;

import java.io.File;
import java.io.IOException;

/** The same exported .ssh directory has Android, Linux-home and mount paths. */
final class SshIdentityPath {
    private SshIdentityPath() { }

    static String portable(File nativeHome, String requested) {
        String[] roots = {new File(nativeHome, ".ssh").getAbsolutePath(),
                "/home/dev/.ssh", "/home/developer/.ssh", "/mnt/android/app/ssh"};
        for (String root : roots) {
            if (requested.equals(root) || requested.startsWith(root + "/"))
                return "~/.ssh" + requested.substring(root.length());
        }
        return requested;
    }

    static File resolve(File nativeHome, String requested) throws IOException {
        File home = nativeHome.getCanonicalFile();
        String path = portable(home, requested);
        boolean shared = !path.equals(requested);
        if (path.equals("~")) path = home.getPath();
        else if (path.startsWith("~/")) path = home.getPath() + path.substring(1);
        else if (!new File(path).isAbsolute()) path = new File(home, path).getPath();
        File key = new File(path).getCanonicalFile();
        if (shared && !key.toPath().startsWith(new File(home, ".ssh").getCanonicalFile().toPath()))
            throw new IOException("The shared IdentityFile must stay inside ~/.ssh.");
        return key;
    }
}
