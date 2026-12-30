package app.serrin;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

/** What release.json says about the published app. Everything in it is untrusted until checked here. */
final class Release {
    static final long MAX_SIZE = 50L * 1024 * 1024;
    private static final Pattern FILE = Pattern.compile("serrin-\\d{1,10}\\.apk");
    private static final Pattern HASH = Pattern.compile("[0-9a-f]{64}");
    private static final Pattern VERSION = Pattern.compile("[0-9A-Za-z.+-]{1,40}");

    final int code;
    final int minSdk;
    final long size;
    final String version;
    final String file;
    final String sha256;

    Release(int format, String id, long code, String version, String file, long size, String sha256, int minSdk, String installedId) {
        require(format == 1, "format");
        require(installedId.equals(id), "id");
        require(code > 0 && code <= Integer.MAX_VALUE, "code");
        require(VERSION.matcher(version).matches(), "version");
        require(FILE.matcher(file).matches(), "file");
        require(size > 0 && size <= MAX_SIZE, "size");
        require(HASH.matcher(sha256).matches(), "sha256");
        this.code = (int) code;
        this.version = version;
        this.file = file;
        this.size = size;
        this.sha256 = sha256;
        this.minSdk = minSdk;
    }

    static Release read(String json, String installedId) {
        try {
            JSONObject from = new JSONObject(json);
            return new Release(from.getInt("format"), from.getString("id"), from.getLong("code"), from.getString("version"),
                from.getString("file"), from.getLong("size"), from.getString("sha256"), from.getInt("minSdk"), installedId);
        } catch (JSONException | StackOverflowError e) { // Android's reader gives up on deeply nested text.
            throw new IllegalArgumentException("Not a release file", e);
        }
    }

    static MessageDigest digest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    boolean matches(long received, MessageDigest digest) {
        StringBuilder hex = new StringBuilder();
        for (byte b : digest.digest()) hex.append(String.format("%02x", b));
        return received == size && sha256.contentEquals(hex);
    }

    private static void require(boolean valid, String field) {
        if (!valid) throw new IllegalArgumentException("Unexpected " + field);
    }
}
