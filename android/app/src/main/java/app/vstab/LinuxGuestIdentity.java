package app.vstab;

import org.json.JSONObject;

import java.io.IOException;
import java.nio.file.Paths;

/** Account and home reported by the owned local Linux guest. */
final class LinuxGuestIdentity {
    final String username;
    final String home;

    private LinuxGuestIdentity(String username, String home) {
        this.username = username;
        this.home = home;
    }

    static LinuxGuestIdentity fromReport(JSONObject report) throws IOException {
        // Guests predating account reporting retain their installed account and home.
        if (!report.has("username") && !report.has("home"))
            return new LinuxGuestIdentity("developer", "/home/developer");
        Object username = report.opt("username"), home = report.opt("home");
        if (!(username instanceof String) || !(home instanceof String)
                || !(username.equals("dev") || username.equals("developer")))
            throw new IOException("The Linux guest reported an unsupported local account.");
        String directory = (String) home;
        if (!directory.startsWith("/") || directory.equals("/")
                || directory.chars().anyMatch(Character::isISOControl)
                || !Paths.get(directory).normalize().toString().equals(directory))
            throw new IOException("The Linux guest reported an invalid home directory.");
        return new LinuxGuestIdentity((String) username, directory);
    }
}
