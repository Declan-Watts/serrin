package app.serrin;

import android.content.Context;
import android.content.SharedPreferences;

/** The few things this device remembers. */
final class Prefs {
    private static final long DAY = 24 * 60 * 60 * 1000L;
    private final SharedPreferences store;

    Prefs(Context context) {
        store = context.getSharedPreferences("serrin", Context.MODE_PRIVATE);
    }

    /** The address chosen on this device, else the one this app was built with, else null. */
    Address address() {
        try {
            return Address.parse(store.getString("address", BuildConfig.ADDRESS));
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    void address(Address address) {
        store.edit().putString("address", address.link).apply();
    }

    boolean awake() {
        return store.getBoolean("awake", false);
    }

    void awake(boolean on) {
        store.edit().putBoolean("awake", on).apply();
    }

    /** Leaves one update alone for a day. Written at once: installing it may end this process. */
    void later(int code) {
        store.edit().putInt("later", code).putLong("until", System.currentTimeMillis() + DAY).commit();
    }

    boolean isLater(int code) {
        long left = store.getLong("until", 0) - System.currentTimeMillis();
        return store.getInt("later", 0) == code && left > 0 && left <= DAY;
    }

    /** Someone chose this update and is on Android's permission screen. Older versions restart the app from there. */
    void permitting(int code) {
        store.edit().putInt("permitting", code).putLong("permittingSince", System.currentTimeMillis()).commit();
    }

    boolean isPermitting(int code) {
        long since = System.currentTimeMillis() - store.getLong("permittingSince", 0);
        return store.getInt("permitting", 0) == code && since >= 0 && since < DAY / 24;
    }

    /** Android wants a tap for this update, so offer it the next time someone is there. */
    void ask(int code) {
        store.edit().putInt("ask", code).remove("later").commit();
    }

    boolean mustAsk(int code) {
        return store.getInt("ask", 0) == code;
    }

    /** The install Android is working on. Its answer may come after this process has ended. */
    void installing(int session, int code, boolean automatic) {
        store.edit().putInt("session", session).putInt("sessionCode", code).putBoolean("sessionAutomatic", automatic)
            .putLong("sessionSince", System.currentTimeMillis()).commit();
    }

    void installed() {
        store.edit().remove("session").commit();
    }

    int session() {
        return store.getInt("session", -1);
    }

    int sessionCode() {
        return store.getInt("sessionCode", 0);
    }

    boolean sessionAutomatic() {
        return store.getBoolean("sessionAutomatic", false);
    }

    long sessionSince() {
        return store.getLong("sessionSince", 0);
    }
}
