package app.serrin;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.junit.Test;

public class ReleaseTest {
    private static final String ID = "app.serrin.habcd1234";
    /** SHA-256 of "serrin". */
    private static final String HASH = hash("serrin");

    @Test
    public void acceptsAnOrdinaryRelease() {
        Release release = release(1, ID, 3676000, "0.1.0", "serrin-3676000.apk", 6, HASH);
        assertEquals(3676000, release.code);
        assertTrue(release.matches(6, digest("serrin")));
        assertFalse(release.matches(6, digest("Serrin")));
        assertFalse(release.matches(7, digest("serrin")));
    }

    @Test
    public void refusesUnexpectedValues() {
        refuses(2, ID, 1, "1", "serrin-1.apk", 6, HASH);
        refuses(1, "app.serrin.hother123", 1, "1", "serrin-1.apk", 6, HASH);
        refuses(1, ID, 0, "1", "serrin-1.apk", 6, HASH);
        refuses(1, ID, 1L << 32, "1", "serrin-1.apk", 6, HASH);
        refuses(1, ID, 1, "", "serrin-1.apk", 6, HASH);
        refuses(1, ID, 1, "1 <b>free</b>", "serrin-1.apk", 6, HASH);
        refuses(1, ID, 1, "1", "serrin-1.apk", 0, HASH);
        refuses(1, ID, 1, "1", "serrin-1.apk", Release.MAX_SIZE + 1, HASH);
        refuses(1, ID, 1, "1", "serrin-1.apk", 6, HASH.toUpperCase());
        refuses(1, ID, 1, "1", "serrin-1.apk", 6, HASH.substring(1));
    }

    @Test
    public void refusesFilesOutsideTheUpdateFolder() {
        for (String file : new String[] {"", "app.apk", "serrin-.apk", "serrin-1.apk/", "serrin-1.apk\n", "../serrin-1.apk", "/serrin-1.apk",
            "serrin-1.apk?x=.apk", "https://evil.example/serrin-1.apk", "//evil.example/serrin-1.apk", "serrin-1%2e.apk", "serrin-\u0661.apk"})
            refuses(1, ID, 1, "1", file, 6, HASH);
    }

    private static void refuses(int format, String id, long code, String version, String file, long size, String sha256) {
        assertThrows(file, IllegalArgumentException.class, () -> release(format, id, code, version, file, size, sha256));
    }

    private static Release release(int format, String id, long code, String version, String file, long size, String sha256) {
        return new Release(format, id, code, version, file, size, sha256, 26, ID);
    }

    private static MessageDigest digest(String text) {
        MessageDigest digest = Release.digest();
        digest.update(text.getBytes(StandardCharsets.UTF_8));
        return digest;
    }

    private static String hash(String text) {
        StringBuilder hex = new StringBuilder();
        for (byte b : digest(text).digest()) hex.append(String.format("%02x", b));
        return hex.toString();
    }
}
