package app.serrin;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.Test;

public class AddressTest {
    private final Address home = Address.parse("https://ha.example.com/lovelace-home/serrin");

    /** tests/app.test.ts checks every line of the same list, so the command and the app can't drift apart. */
    @Test
    public void agreesWithTheCommand() throws IOException {
        int read = 0;
        try (BufferedReader lines = new BufferedReader(new InputStreamReader(
                AddressTest.class.getResourceAsStream("/addresses.txt"), StandardCharsets.UTF_8))) {
            for (String line; (line = lines.readLine()) != null; ) {
                if (line.isEmpty() || line.startsWith("#")) continue;
                read++;
                String[] parts = line.split("\t", 2);
                String typed = unescape(parts[0]);
                if (parts[1].equals("!")) {
                    assertThrows(typed, IllegalArgumentException.class, () -> Address.parse(typed));
                    continue;
                }
                Address address = Address.parse(typed);
                assertEquals(parts[1].equals("=") ? typed : parts[1], address.link);
                assertTrue(typed, address.owns(address.link) && address.starts(address.link));
            }
        }
        assertTrue("Only " + read + " addresses", read > 50);
    }

    @Test
    public void refusesNothingAtAll() {
        assertThrows(IllegalArgumentException.class, () -> Address.parse(null));
    }

    private static String unescape(String text) {
        Matcher code = Pattern.compile("\\\\u([0-9A-F]{4})").matcher(text);
        StringBuffer plain = new StringBuffer();
        while (code.find()) code.appendReplacement(plain, Matcher.quoteReplacement(String.valueOf((char) Integer.parseInt(code.group(1), 16))));
        return code.appendTail(plain).toString();
    }

    @Test
    public void knowsWhichDocumentsAreTheStartDashboard() {
        assertTrue(home.loads("https://ha.example.com/lovelace-home/serrin?auth_callback=1"));
        assertFalse(home.loads("https://ha.example.com/auth/authorize"));
        assertFalse(home.loads("https://ha.example.com/local/page.html"));
        Address bare = Address.parse("https://ha.example.com");
        assertTrue(bare.loads("https://ha.example.com/?auth_callback=1"));
        assertFalse(bare.loads("https://ha.example.com/local/page.html"));
        assertFalse(bare.loads("https://ha.example.com/auth/authorize"));
    }

    @Test
    public void onlyItsOwnOriginIsHome() {
        assertTrue(home.owns("https://ha.example.com"));
        assertTrue(home.owns("https://ha.example.com:443/config?x=https://evil.example"));
        assertTrue(home.owns("https://HA.example.com/a|b c"));
        for (String url : new String[] {null, "", "about:blank", "http://ha.example.com/", "https://ha.example.com:8123/", "https://ha.example.com.evil.example/",
            "https://evil.example/https://ha.example.com/", "https://ha.example.com@evil.example/", "https://ha.example.com\\.evil.example/",
            "https://ha.example.com./", "https://a.ha.example.com/", "blob:https://ha.example.com/1", "javascript:'https://ha.example.com/'", " https://ha.example.com/", "//ha.example.com/"})
            assertFalse(url, home.owns(url));
    }

    @Test
    public void hidesTheMenuOnlyOnTheStartDashboard() {
        assertTrue(home.kiosk("https://ha.example.com/lovelace-home/serrin"));
        assertTrue(home.kiosk("https://ha.example.com/lovelace-home/serrin/?auth_callback=1#x"));
        assertFalse(home.kiosk("https://ha.example.com/lovelace-home/serrin-two"));
        assertFalse(home.kiosk("https://ha.example.com/lovelace-home"));
        assertFalse(home.kiosk("https://ha.example.com/config/dashboard"));
        assertFalse(home.kiosk("https://evil.example/lovelace-home/serrin"));
        assertTrue(Address.parse("https://ha.example.com/lovelace-home").kiosk("https://ha.example.com/lovelace-home/0"));
    }

    @Test
    public void aBareAddressKeepsTheMenuAndCountsAsTheStart() {
        Address bare = Address.parse("https://ha.example.com");
        assertFalse(bare.kiosk("https://ha.example.com/lovelace/0"));
        assertTrue(bare.starts("https://ha.example.com/lovelace/0"));
        assertFalse(bare.starts("https://ha.example.com/auth/authorize?x=1"));
    }

    @Test
    public void knowsTheSignInPages() {
        assertTrue(home.signIn("https://ha.example.com/auth/authorize?redirect_uri=x"));
        assertFalse(home.signIn("https://ha.example.com/authors"));
        assertFalse(home.signIn("https://evil.example/auth/authorize"));
        assertEquals("https://ha.example.com/local/serrin/app/", home.updates());
    }
}
