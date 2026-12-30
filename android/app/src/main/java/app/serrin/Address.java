package app.serrin;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The dashboard's link, and the rules about what counts as part of the same Home Assistant.
 * tools/app.ts has the same rules, and both are tested with addresses.txt.
 */
final class Address {
    private static final Pattern START = Pattern.compile(
        "^(https?)://(\\[[0-9a-f:]+\\]|[a-z0-9_-]+(?:\\.[a-z0-9_-]+)*)(?::(\\d{1,5}))?(?=[/?#]|\\z)", Pattern.CASE_INSENSITIVE);
    private static final Pattern REST = Pattern.compile("(?:[\\w\\-.~!$&()*+,;=:@/?\\[\\]]|%[0-9A-Fa-f]{2})*+");
    private static final Pattern DOTS = Pattern.compile("/\\.\\.?(/|\\z)");
    /** Browsers read 010.0.0.1 as 8.0.0.1, and 10.1 as 10.0.0.1. Only the plain spelling is safe. */
    private static final Pattern NUMERIC = Pattern.compile("(?:.*\\.)?(?:\\d+|0x[0-9a-f]*)");
    private static final Pattern IPV4 = Pattern.compile("(?:(?:0|[1-9]\\d?|1\\d\\d|2[0-4]\\d|25[0-5])(?:\\.(?!\\z)|\\z)){4}");
    private static final Pattern LOCAL = Pattern.compile(
        "^(localhost|[^.:/]+|.+\\.(local|lan|home|internal)|10\\..+|192\\.168\\..+|172\\.(1[6-9]|2\\d|3[01])\\..+)(:\\d+)?(/.*)?$|^[^/]+:8123(/.*)?$",
        Pattern.CASE_INSENSITIVE);

    /** What a copied link may bring along. Java and JavaScript disagree about trim(), so both spell it out. */
    private static final Pattern SPACE = Pattern.compile("^[\\u0000-\\u0020\\u00A0\\u2000-\\u200B\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+|[\\u0000-\\u0020\\u00A0\\u2000-\\u200B\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+\\z");

    final String link;
    final String origin;
    private final String path;

    private Address(String link) {
        this.link = link;
        origin = origin(link);
        path = path(link);
    }

    /** Reads what someone typed. Without a scheme, addresses on a home network get http and the rest https. */
    static Address parse(String typed) {
        String text = typed == null ? "" : SPACE.matcher(typed).replaceAll("");
        if (!text.contains("://")) text = (LOCAL.matcher(text).matches() ? "http://" : "https://") + text;
        Matcher match = START.matcher(text);
        String origin = origin(text);
        if (origin == null || !match.find()) throw new IllegalArgumentException("Not a web address");
        String rest = text.substring(match.end()).split("#", 2)[0];
        if (!REST.matcher(rest).matches() || DOTS.matcher(rest.split("\\?", 2)[0]).find())
            throw new IllegalArgumentException("Not a plain path");
        return new Address(origin + (rest.startsWith("/") ? "" : "/") + rest);
    }

    /** Scheme, host and port in the browser's spelling, or null for anything that isn't a plain http(s) link. */
    static String origin(String url) {
        Matcher match = START.matcher(url == null ? "" : url);
        if (!match.find()) return null;
        String scheme = match.group(1).toLowerCase(Locale.ROOT);
        String host = match.group(2).toLowerCase(Locale.ROOT);
        if (NUMERIC.matcher(host).matches() && !IPV4.matcher(host).matches()) return null;
        if (host.startsWith("[")) host = ipv6(host);
        int usual = scheme.equals("https") ? 443 : 80;
        int port = match.group(3) == null ? usual : Integer.parseInt(match.group(3));
        if (host == null || port < 1 || port > 65535) return null;
        return scheme + "://" + host + (port == usual ? "" : ":" + port);
    }

    /** The shortest spelling, with the first longest run of zeros left out. Android's own reader may ask the network. */
    private static String ipv6(String host) {
        String[] halves = host.substring(1, host.length() - 1).split("::", -1);
        String[] start = groups(halves[0]);
        String[] end = halves.length == 2 ? groups(halves[1]) : new String[0];
        if (halves.length > 2 || start == null || end == null) return null;
        int zeros = 8 - start.length - end.length;
        if (halves.length == 2 ? zeros < 1 : zeros != 0) return null;
        StringBuilder all = new StringBuilder();
        for (String group : start) all.append(':').append(Integer.toHexString(Integer.parseInt(group, 16)));
        for (int i = 0; i < zeros; i++) all.append(":0");
        for (String group : end) all.append(':').append(Integer.toHexString(Integer.parseInt(group, 16)));
        all.append(':');
        for (int length = 8; length > 1; length--) {
            StringBuilder run = new StringBuilder(":");
            for (int i = 0; i < length; i++) run.append("0:");
            int at = all.indexOf(run.toString());
            if (at < 0) continue;
            String before = all.substring(at == 0 ? 0 : 1, at);
            String after = all.substring(at + run.length());
            return "[" + before + "::" + (after.isEmpty() ? "" : after.substring(0, after.length() - 1)) + "]";
        }
        return "[" + all.substring(1, all.length() - 1) + "]";
    }

    private static String[] groups(String half) {
        if (half.isEmpty()) return new String[0];
        String[] groups = half.split(":", -1);
        for (String group : groups) if (group.isEmpty() || group.length() > 4) return null;
        return groups;
    }

    static String path(String url) {
        Matcher match = START.matcher(url == null ? "" : url);
        String path = match.find() ? url.substring(match.end()).split("[?#]", 2)[0] : "";
        while (path.endsWith("/")) path = path.substring(0, path.length() - 1);
        return path;
    }

    boolean owns(String url) {
        return origin.equals(origin(url));
    }

    /** Whether a page belongs to the start dashboard, including its own views when the link names no view. */
    boolean starts(String url) {
        String other = path(url);
        return owns(url) && !signIn(url) && (other.equals(path) || other.startsWith(path + "/"));
    }

    /** A bare address opens whatever dashboard Home Assistant prefers, which may need its menu. */
    boolean kiosk(String url) {
        return !path.isEmpty() && starts(url);
    }

    /** Whether a newly loaded document is the start dashboard, so Home Assistant should appear in it. */
    boolean loads(String url) {
        return kiosk(url) || path.isEmpty() && owns(url) && path(url).isEmpty();
    }

    boolean signIn(String url) {
        return owns(url) && (path(url) + "/").startsWith("/auth/");
    }

    String updates() {
        return origin + "/local/serrin/app/";
    }
}
