package app.serrin;

import android.app.Activity;
import android.app.Application;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Updates the app from the household's own Home Assistant. Android only accepts an update signed with the same
 * key, so a wrong or damaged file can't replace the app. The checks here stop it from being offered at all.
 */
final class Update implements Application.ActivityLifecycleCallbacks {
    enum State { UNKNOWN, CHECKING, CURRENT, NONE, READY, INSTALLING, UNREACHABLE, REFUSED, FAILED }

    private static final String TAG = "SerrinUpdate";
    private static final int TIMEOUT = 15_000;
    /** Long enough to tell leaving the app from a quick trip to another screen. */
    private static final long LEAVING = 3_000;
    /** How long one attempt may take, including Android's own question. */
    private static final long ANSWER = 5 * 60_000;
    private static Update instance;

    private final Context context;
    private final Prefs prefs;
    private final File folder;
    private final PackageInstaller installer;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Set<Runnable> screens = new HashSet<>();
    private final Runnable left = this::left;
    private State state = State.UNKNOWN;
    private Release release;
    private Attempt attempt;
    private Activity front;
    private int visible;
    private boolean away;
    private long checked = Long.MIN_VALUE;
    /** Counts checks and address changes, so a late result can tell that it is no longer wanted. */
    private int turn;
    private boolean someoneThere;

    /** One try at installing one version. Whatever arrives late is compared with the current one. Main thread only. */
    private static final class Attempt {
        final int code;
        final boolean automatic;
        int session = -1;

        Attempt(int code, boolean automatic) {
            this.code = code;
            this.automatic = automatic;
        }
    }

    static Update of(Context context) {
        if (instance == null) instance = new Update(context.getApplicationContext());
        return instance;
    }

    private Update(Context context) {
        this.context = context;
        prefs = new Prefs(context);
        folder = new File(context.getCacheDir(), "update");
        installer = context.getPackageManager().getPackageInstaller();
        ((Application) context).registerActivityLifecycleCallbacks(this);
        if (installer.getSessionInfo(prefs.session()) == null) {
            prefs.installed();
            return;
        }
        // Android is still working on, or asking about, an install from before this process.
        attempt = new Attempt(prefs.sessionCode(), prefs.sessionAutomatic());
        attempt.session = prefs.session();
        state = State.INSTALLING;
        limit(attempt, Math.max(0, Math.min(ANSWER, prefs.sessionSince() + ANSWER - System.currentTimeMillis())));
    }

    State state() {
        return state;
    }

    // Screens. Each activity calls of() when it is created, so all of them are counted.

    void watch(Runnable screen) {
        screens.add(screen);
    }

    void unwatch(Runnable screen) {
        screens.remove(screen);
    }

    /** Someone is using the app, so an update that was about to install by itself waits. */
    void touched() {
        someoneThere = true;
    }

    @Override
    public void onActivityStarted(Activity activity) {
        visible++;
        away = false;
        main.removeCallbacks(left);
        touched();
    }

    @Override
    public void onActivityResumed(Activity activity) {
        front = activity;
        carryOn();
    }

    @Override
    public void onActivityPaused(Activity activity) {
        if (front == activity) front = null;
    }

    @Override
    public void onActivityStopped(Activity activity) {
        if (--visible == 0) main.postDelayed(left, LEAVING);
    }

    @Override
    public void onActivityCreated(Activity activity, Bundle state) {}

    @Override
    public void onActivitySaveInstanceState(Activity activity, Bundle state) {}

    @Override
    public void onActivityDestroyed(Activity activity) {}

    private void left() {
        away = true;
        installQuietly();
    }

    /** Continues an update once its person is back from Android's permission screen. */
    private void carryOn() {
        if (front == null || state != State.READY || !prefs.isPermitting(release.code)) return;
        prefs.permitting(0);
        if (allowed()) install(false);
        else prefs.later(release.code);
    }

    CharSequence describe(Context screen) {
        switch (state) {
            case CHECKING: return screen.getString(R.string.update_checking);
            case CURRENT: return screen.getString(R.string.update_current);
            case NONE: return screen.getString(R.string.update_none);
            case READY: return screen.getString(R.string.update_ready, release.version, release.code);
            case INSTALLING: return screen.getString(R.string.update_installing);
            case UNREACHABLE: return screen.getString(R.string.update_unreachable);
            case REFUSED: return screen.getString(R.string.update_refused);
            case FAILED: return screen.getString(R.string.update_failed);
            default: return screen.getString(R.string.update_unknown);
        }
    }

    private void become(State next) {
        state = next;
        carryOn();
        for (Runnable screen : screens.toArray(new Runnable[0])) screen.run();
    }

    // Checking

    boolean checkedWithin(long time) {
        return checked != Long.MIN_VALUE && SystemClock.elapsedRealtime() - checked < time;
    }

    void check() {
        Address address = prefs.address();
        if (address == null || state == State.CHECKING || attempt != null) return;
        checked = SystemClock.elapsedRealtime();
        int mine = ++turn;
        become(State.CHECKING);
        worker.execute(() -> {
            Release found = null;
            State result;
            try {
                found = find(address);
                result = found == null ? State.NONE : found.code <= BuildConfig.VERSION_CODE ? State.CURRENT : State.READY;
            } catch (IOException e) {
                Log.w(TAG, "Could not check", e);
                result = State.UNREACHABLE;
            } catch (RuntimeException e) {
                Log.w(TAG, "Refused", e);
                result = State.REFUSED;
            }
            if (result != State.READY) clear(null);
            Release next = found;
            State now = result;
            main.post(() -> {
                if (mine != turn) return;
                release = now == State.READY ? next : null;
                // Android cuts an app off soon after it is left, so look again when it is next opened.
                if (now == State.UNREACHABLE && visible == 0) checked = Long.MIN_VALUE;
                become(now);
                if (away) installQuietly();
            });
        });
    }

    /** The dashboard is now on another Home Assistant, so nothing the last one published counts. */
    void moved() {
        turn++;
        release = null;
        checked = Long.MIN_VALUE;
        prefs.permitting(0);
        if (attempt != null) {
            prefs.later(0);
            end(attempt, State.UNKNOWN);
        } else {
            become(State.UNKNOWN);
            check();
        }
    }

    /** Reads release.json and leaves a newer app, fully checked, in the cache folder. */
    private Release find(Address address) throws IOException {
        // Home Assistant lets browsers and proxies keep these files for a month.
        byte[] json = fetch(address, "release.json?t=" + System.currentTimeMillis(), 16 * 1024, null);
        if (json == null) return null;
        Release found = Release.read(new String(json, StandardCharsets.UTF_8), context.getPackageName());
        if (found.code <= BuildConfig.VERSION_CODE) return found;
        if (found.minSdk > Build.VERSION.SDK_INT) throw new IllegalArgumentException("Needs a newer Android");
        clear(found);
        File file = file(found);
        if (file.exists() && intact(file, found)) return found;
        folder.mkdirs();
        try (OutputStream out = new FileOutputStream(file)) {
            if (fetch(address, found.file, found.size, out) == null) throw new IOException("The app file is missing");
        }
        if (!intact(file, found)) {
            file.delete();
            throw new IllegalArgumentException("Not the described app");
        }
        return found;
    }

    /** Null when there is no such file. Redirects may not leave the household's own address. */
    private static byte[] fetch(Address address, String name, long limit, OutputStream out) throws IOException {
        URL url = new URL(address.updates() + name);
        for (int hop = 0; hop < 4; hop++) {
            HttpURLConnection connection = (HttpURLConnection) url.openConnection();
            try {
                connection.setConnectTimeout(TIMEOUT);
                connection.setReadTimeout(TIMEOUT);
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setRequestProperty("Cache-Control", "no-cache");
                connection.setRequestProperty("Accept-Encoding", "identity");
                int status = connection.getResponseCode();
                if (status >= 300 && status < 400 && connection.getHeaderField("Location") != null) {
                    url = new URL(url, connection.getHeaderField("Location"));
                    if (!address.owns(url.toString())) throw new IllegalArgumentException("Redirected elsewhere");
                    continue;
                }
                if (status == 404) return null;
                if (status != 200) throw new IOException("HTTP " + status);
                ByteArrayOutputStream kept = new ByteArrayOutputStream();
                try (InputStream in = connection.getInputStream()) {
                    copy(in, out == null ? kept : out, limit, null);
                }
                return kept.toByteArray();
            } finally {
                connection.disconnect();
            }
        }
        throw new IOException("Too many redirects");
    }

    private static long copy(InputStream in, OutputStream out, long limit, MessageDigest digest) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        long total = 0;
        for (int count; (count = in.read(buffer)) >= 0; ) {
            total += count;
            if (total > limit) throw new IllegalArgumentException("Larger than expected");
            if (out != null) out.write(buffer, 0, count);
            if (digest != null) digest.update(buffer, 0, count);
        }
        return total;
    }

    private boolean intact(File file, Release expected) throws IOException {
        MessageDigest digest = Release.digest();
        long size;
        try (InputStream in = new FileInputStream(file)) {
            size = copy(in, null, expected.size, digest);
        }
        return expected.matches(size, digest) && ours(file, expected);
    }

    /** Same app, same signing key, and the version release.json promised. */
    @SuppressWarnings("deprecation") // The replacement is missing on Android 8, and Android checks the key again.
    private boolean ours(File file, Release expected) {
        PackageManager packages = context.getPackageManager();
        PackageInfo next = packages.getPackageArchiveInfo(file.getPath(), PackageManager.GET_SIGNATURES);
        try {
            PackageInfo current = packages.getPackageInfo(context.getPackageName(), PackageManager.GET_SIGNATURES);
            return next != null && current.packageName.equals(next.packageName) && next.versionCode == expected.code
                && next.signatures != null && next.signatures.length > 0
                && new HashSet<Signature>(Arrays.asList(current.signatures)).equals(new HashSet<>(Arrays.asList(next.signatures)));
        } catch (PackageManager.NameNotFoundException e) {
            throw new IllegalStateException(e);
        }
    }

    private File file(Release release) {
        return new File(folder, release.file);
    }

    private void clear(Release except) {
        File[] files = folder.listFiles();
        if (files != null) for (File file : files) if (except == null || !file.getName().equals(except.file)) file.delete();
    }

    // Installing

    private boolean allowed() {
        return context.getPackageManager().canRequestPackageInstalls();
    }

    /** From Android 12 an app may update itself without a tap, once it is allowed to install apps. */
    private boolean silent() {
        return Build.VERSION.SDK_INT >= 31 && allowed() && !prefs.mustAsk(release.code);
    }

    /** The version waiting to be installed, or 0. */
    int ready() {
        return state == State.READY ? release.code : 0;
    }

    /** The version to ask about now, or 0. */
    int offered() {
        int code = ready();
        return code != 0 && !silent() && !prefs.isLater(code) && !prefs.isPermitting(code) ? code : 0;
    }

    boolean needsPermission() {
        return !allowed();
    }

    void later(int code) {
        prefs.later(code);
    }

    void installQuietly() {
        if (state == State.READY && silent() && !prefs.isLater(release.code) && !prefs.isPermitting(release.code)) install(true);
    }

    /** Someone asked for this version. Android needs their permission the first time. */
    void begin(Activity activity, int code) {
        if (code == 0 || code != ready()) return;
        if (allowed()) {
            install(false);
            return;
        }
        try {
            prefs.permitting(code);
            activity.startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName())));
        } catch (RuntimeException e) {
            Log.w(TAG, "No permission screen", e);
            prefs.permitting(0);
            prefs.later(code);
            become(State.FAILED);
        }
    }

    private void install(boolean automatic) {
        Release chosen = release;
        Attempt mine = attempt = new Attempt(chosen.code, automatic);
        if (automatic) someoneThere = false;
        // Whatever happens next, this version isn't tried again by itself today.
        prefs.later(chosen.code);
        become(State.INSTALLING);
        limit(mine, ANSWER);
        worker.execute(() -> {
            int id = -1;
            boolean staged = false;
            try {
                for (PackageInstaller.SessionInfo old : installer.getMySessions()) abandon(old.getSessionId());
                if (!file(chosen).exists() || !intact(file(chosen), chosen)) throw new IOException("The download is gone");
                id = stage(file(chosen));
                prefs.installing(id, chosen.code, automatic);
                staged = true;
            } catch (IOException | RuntimeException e) {
                Log.w(TAG, "Could not install", e);
            }
            int session = id;
            boolean ready = staged;
            main.post(() -> {
                mine.session = session;
                if (ready) commit(mine);
                else end(mine, State.FAILED);
            });
        });
    }

    /** The last decision is made here, where every touch, return and address change also arrives. */
    private void commit(Attempt mine) {
        if (mine != attempt || mine.automatic && someoneThere) {
            if (mine == attempt) prefs.later(0);
            end(mine, State.READY);
            return;
        }
        // Android fills in the outcome, so this one has to be mutable.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        try (PackageInstaller.Session session = installer.openSession(mine.session)) {
            session.commit(PendingIntent.getBroadcast(context, mine.session, new Intent(context, Result.class), flags).getIntentSender());
        } catch (IOException | RuntimeException e) {
            Log.w(TAG, "Could not install", e);
            end(mine, State.FAILED);
        }
    }

    private void limit(Attempt mine, long time) {
        main.postDelayed(() -> {
            if (mine == attempt) end(mine, State.READY);
        }, time);
    }

    /** Ends this attempt and touches no other. Without a release to go back to, the next step is a new check. */
    private void end(Attempt over, State next) {
        boolean current = over == attempt;
        if (current) attempt = null;
        if (over.session == prefs.session()) prefs.installed();
        abandon(over.session);
        if (!current) return;
        become(release == null ? State.UNKNOWN : next);
        if (release == null && visible > 0) check();
    }

    private int stage(File file) throws IOException {
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(context.getPackageName());
        params.setSize(file.length());
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id);
             InputStream in = new FileInputStream(file); OutputStream out = session.openWrite("app.apk", 0, file.length())) {
            copy(in, out, file.length(), null);
            session.fsync(out);
        }
        return id;
    }

    private void abandon(int session) {
        try {
            installer.abandonSession(session);
        } catch (RuntimeException e) {
            Log.i(TAG, "Session already closed");
        }
    }

    @SuppressWarnings("deprecation")
    private void finished(Intent result) {
        int id = result.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
        int status = result.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        Attempt mine = attempt;
        if (id == -1 || mine == null || id != mine.session) return; // An attempt that was given up.
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent question = result.getParcelableExtra(Intent.EXTRA_INTENT);
            if (!mine.automatic && front != null && question != null) {
                try {
                    front.startActivity(question);
                    return;
                } catch (RuntimeException e) {
                    Log.w(TAG, "Could not ask", e);
                }
            }
            // Nobody asked for this now. The app offers it the next time someone is there.
            prefs.ask(mine.code);
            end(mine, State.READY);
            return;
        }
        if (status != PackageInstaller.STATUS_SUCCESS)
            Log.w(TAG, "Not installed: " + result.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        // Saying no to Android's question isn't a failure.
        end(mine, status == PackageInstaller.STATUS_FAILURE_ABORTED ? State.READY : State.FAILED);
    }

    public static final class Result extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            of(context).finished(intent);
        }
    }
}
