package app.vstab;

import android.content.Context;
import android.net.Uri;

import androidx.test.platform.app.InstrumentationRegistry;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.KeyPair;
import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.UUID;

import static org.junit.Assert.*;

/** Key authentication must work directly from Android storage, before Linux boots. */
public final class NativeSshKeysTest {
    @Test public void encryptedImportedKeyRetainsItsPassphraseRequirement() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        KeyPair pair = KeyPair.genKeyPair(new JSch(), KeyPair.RSA, 2048);
        byte[] passphrase = "vstab-test-passphrase".getBytes(StandardCharsets.UTF_8);
        File source = new File(context.getCacheDir(), "encrypted-key-" + UUID.randomUUID());
        File imported = null;
        byte[] bytes = null;
        try {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            pair.writePrivateKey(output, passphrase);
            bytes = output.toByteArray(); Files.write(source.toPath(), bytes);
            assertTrue(NativeSshKeys.isEncrypted(context, Uri.fromFile(source)));
            String identity = NativeSshKeys.importKey(context, Uri.fromFile(source));
            imported = SshIdentityPath.resolve(new File(context.getFilesDir(), "home"), identity);
            assertArrayEquals(bytes, Files.readAllBytes(imported.toPath()));
            assertTrue("Import must preserve encryption for the connection-time prompt",
                    NativeSshKeys.isEncrypted(context, Uri.fromFile(imported)));
            KeyPair reloaded = KeyPair.load(new JSch(), Files.readAllBytes(imported.toPath()), null);
            try {
                assertFalse(reloaded.decrypt("wrong-passphrase"));
                assertTrue(reloaded.decrypt(passphrase));
            } finally { reloaded.dispose(); }
        } finally {
            pair.dispose(); Arrays.fill(passphrase, (byte) 0);
            if (bytes != null) Arrays.fill(bytes, (byte) 0);
            source.delete(); if (imported != null) imported.delete();
        }
    }

    @Test public void unencryptedKeyDoesNotRequireASecret() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        KeyPair pair = KeyPair.genKeyPair(new JSch(), KeyPair.RSA, 2048);
        File source = new File(context.getCacheDir(), "plain-key-" + UUID.randomUUID());
        byte[] bytes = null;
        try {
            ByteArrayOutputStream output = new ByteArrayOutputStream(); pair.writePrivateKey(output);
            bytes = output.toByteArray(); Files.write(source.toPath(), bytes);
            assertFalse(NativeSshKeys.isEncrypted(context, Uri.fromFile(source)));
        } finally {
            pair.dispose(); if (bytes != null) Arrays.fill(bytes, (byte) 0); source.delete();
        }
    }
}
