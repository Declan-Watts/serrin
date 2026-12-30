package app.serrin;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.drawable.Icon;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebBackForwardList;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.time.LocalTime;
import java.util.Arrays;
import java.util.Collections;

/** The household's dashboard, full screen. */
public final class Dashboard extends Activity {
    private static final String TAG = "Serrin";
    private static final int SETUP = 1;
    private static final int MICROPHONE = 2;
    private static final long SECOND = 1000;
    private static final long MINUTE = 60 * SECOND;
    private static final long HOUR = 60 * MINUTE;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable retry = this::open;
    private final Runnable rebuild = this::open;
    private final Runnable unanswered = () -> fail(getString(R.string.problem_no_answer));
    private final Runnable tick = this::tick;
    private final Runnable unstarted = this::unstarted;
    private final Runnable readAnswer = this::readAnswer;
    private final Runnable settled = () -> {
        matchBars();
        offerUpdate();
    };
    private final Runnable updateChanged = this::offerUpdate;
    private final ConnectivityManager.NetworkCallback network = new ConnectivityManager.NetworkCallback() {
        @Override
        public void onAvailable(Network network) {
            main.post(() -> {
                if (problem != null) open();
            });
        }
    };

    private Prefs prefs;
    private Update update;
    private volatile Address address; // Also read on the page's own thread.
    private WebView web;
    private View cover;
    private View problem;
    private String reason;
    private AlertDialog offer;
    private int offered;
    private PermissionRequest microphone;
    private boolean settingUp;
    private boolean declined;
    private boolean reopened;
    private boolean started;
    private boolean resumed;
    private boolean loading;
    private boolean failed;
    private boolean fresh;
    private boolean reloadDue;
    private boolean longAway;
    private boolean barsHidden;
    private int crashes;
    private long crashed;
    private long touched;
    private long hidden;
    private long compared;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Android keeps the Home app apart from ordinary windows. Without this, switching to it leaves a second page running.
        for (ActivityManager.AppTask other : getSystemService(ActivityManager.class).getAppTasks())
            if (other.getTaskInfo().id != getTaskId()) other.finishAndRemoveTask();
        settingUp = state != null && state.getBoolean("settingUp");
        prefs = new Prefs(this);
        update = Update.of(this);
        setContentView(R.layout.dashboard);
        Edges.clear(findViewById(R.id.root));
        cover = findViewById(R.id.cover);
        touched = SystemClock.elapsedRealtime();
        if (Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(network);
        getSystemService(ShortcutManager.class).setDynamicShortcuts(Collections.singletonList(
            new ShortcutInfo.Builder(this, "settings").setShortLabel(getString(R.string.settings))
                .setIcon(Icon.createWithResource(this, R.mipmap.ic_launcher))
                .setIntent(new Intent(Intent.ACTION_APPLICATION_PREFERENCES, null, this, Settings.class)).build()));
    }

    @Override
    protected void onStart() {
        super.onStart();
        started = true;
        long away = hidden > 0 ? SystemClock.elapsedRealtime() - hidden : 0;
        // Someone who only ever opens it briefly gets a change they left behind as they return.
        longAway = away >= HOUR || reloadDue && away >= MINUTE;
        touched = SystemClock.elapsedRealtime(); // Someone just opened it, so don't reload under them.
        update.watch(updateChanged);
        Address saved = prefs.address();
        if (saved == null) return;
        Address before = address;
        if (before == null || !before.link.equals(saved.link)) {
            address = saved;
            if (before != null && !before.origin.equals(saved.origin)) {
                // Nothing of the last house may stay in reach while the next one loads.
                cover.setVisibility(View.VISIBLE);
                clearProblem();
                hideCovered();
                discard();
            }
            open();
        } else if (web == null || problem != null || loading) {
            open();
        } else {
            web.onResume();
            expectStart(web.getUrl());
            compare();
            reloadWhenIdle();
        }
        main.postDelayed(tick, 5 * SECOND);
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (prefs.awake()) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hideBars();
        if (prefs.address() == null) {
            setUp();
            return;
        }
        if (address != null && !update.checkedWithin(6 * HOUR)) update.check();
        offerUpdate();
    }

    @Override
    protected void onPause() {
        resumed = false;
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onStop() {
        started = false;
        hidden = SystemClock.elapsedRealtime();
        for (Runnable waiting : new Runnable[] {tick, retry, rebuild, unanswered, unstarted, readAnswer, settled}) main.removeCallbacks(waiting);
        if (web != null) web.onPause();
        update.unwatch(updateChanged);
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(network);
        if (offer != null) offer.dismiss();
        discard();
        super.onDestroy();
    }

    /** Asks for the address once. Leaving that question unanswered leaves the app, instead of asking again. */
    private void setUp() {
        if (settingUp) return;
        if (declined && !reopened) {
            finish();
            return;
        }
        declined = reopened = false;
        settingUp = true;
        startActivityForResult(new Intent(this, Setup.class), SETUP);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != SETUP) return;
        settingUp = false;
        declined = result != RESULT_OK;
    }

    /** Opened again from its icon, which also closes Setup. That isn't a refusal. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        reopened = true;
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("settingUp", settingUp);
    }

    @Override
    public void onConfigurationChanged(Configuration now) {
        super.onConfigurationChanged(now);
        // Colours, margins and text sizes may all have changed. The page itself stays as it is.
        cover.setBackgroundColor(getColor(R.color.page));
        if (web != null) web.setBackgroundColor(getColor(R.color.page));
        if (problem != null) showProblem();
        matchBars();
    }

    /** Android shows the system bars again for a dialog, another screen or a locked one. */
    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) hideBars();
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        touched();
        return super.dispatchTouchEvent(event);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        touched();
        return super.dispatchKeyEvent(event);
    }

    private void touched() {
        touched = SystemClock.elapsedRealtime();
        longAway = false;
        update.touched();
        settleSoon();
    }

    private boolean idle(long time) {
        return SystemClock.elapsedRealtime() - touched >= time;
    }

    /** A wall tablet shows only the dashboard. A swipe from the edge brings the bars back for a moment. */
    @SuppressWarnings("deprecation") // Android 10 and older.
    private void hideBars() {
        boolean hide = HomeApp.active(this);
        if (!hide && !barsHidden) return;
        barsHidden = hide;
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController bars = getWindow().getInsetsController();
            if (bars == null) return;
            bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            if (hide) bars.hide(WindowInsets.Type.systemBars());
            else bars.show(WindowInsets.Type.systemBars());
        } else {
            View window = getWindow().getDecorView();
            int hidden = View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            int others = window.getSystemUiVisibility() & ~hidden;
            window.setSystemUiVisibility(hide ? others | hidden : others);
        }
    }

    // The strips behind the system bars. The dashboard has its own day and night, so they take the page's colour.

    private void settleSoon() {
        main.removeCallbacks(settled);
        main.postDelayed(settled, SECOND);
    }

    private void matchBars() {
        if (web == null || problem != null || cover.getVisibility() == View.VISIBLE) {
            paintBars(getColor(R.color.page));
            return;
        }
        if (!resumed || web.getWidth() < 4 || web.getHeight() < 4) return;
        int[] corner = new int[2];
        web.getLocationInWindow(corner);
        Bitmap pixel = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
        try {
            PixelCopy.request(getWindow(), new Rect(corner[0] + 1, corner[1] + 1, corner[0] + 2, corner[1] + 2), pixel, result -> {
                if (result == PixelCopy.SUCCESS && problem == null) paintBars(pixel.getPixel(0, 0));
            }, main);
        } catch (IllegalArgumentException e) {
            Log.i(TAG, "The window isn't drawn yet");
        }
    }

    @SuppressWarnings("deprecation") // The newer calls need Android 11, and do nothing more.
    private void paintBars(int color) {
        findViewById(R.id.root).setBackgroundColor(color);
        getWindow().setStatusBarColor(color);
        int icons = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= 27) {
            getWindow().setNavigationBarColor(color);
            icons |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        View window = getWindow().getDecorView();
        int others = window.getSystemUiVisibility() & ~icons;
        window.setSystemUiVisibility(Color.luminance(color) > 0.4 ? others | icons : others);
    }

    // Loading

    /** Loads the start page, with nothing behind it for Back to return to. */
    private void open() {
        main.removeCallbacks(retry);
        main.removeCallbacks(rebuild);
        if (!started || address == null) return;
        if (web == null) build();
        fresh = true;
        web.onResume();
        web.stopLoading(); // Otherwise an address that is still waiting for an answer isn't asked again.
        expectAnswer();
        web.loadUrl(address.link);
    }

    private void expectAnswer() {
        loading = true;
        failed = false;
        reloadDue = false;
        main.removeCallbacks(unanswered);
        main.postDelayed(unanswered, 20 * SECOND);
    }

    /** Only a page that is certainly Home Assistant's may be shown. Anything else that got this far is covered. */
    private boolean ours(WebView view, String url) {
        if (view != web || failed) return false;
        if (address.owns(url)) return true;
        astray(url);
        return false;
    }

    private void opened() {
        main.removeCallbacks(unanswered);
        loading = false;
        cover.setVisibility(View.GONE);
        clearProblem();
        hideCovered();
    }

    /** What is covered can't be seen, so a screen reader shouldn't find it either. */
    private void hideCovered() {
        boolean covered = problem != null || cover.getVisibility() == View.VISIBLE;
        findViewById(R.id.page).setImportantForAccessibility(
            covered ? View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS : View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        cover.setImportantForAccessibility(
            problem != null ? View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS : View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
    }

    private void clearProblem() {
        if (problem == null) return;
        ((ViewGroup) problem.getParent()).removeView(problem);
        problem = null;
    }

    /** The start page may arrive without the scripts that fill it, for example while Home Assistant restarts. */
    private void expectStart(String url) {
        main.removeCallbacks(unstarted);
        if (address.loads(url)) main.postDelayed(unstarted, MINUTE);
    }

    private void unstarted() {
        ask(Page.STARTED, running -> {
            if (started && problem == null && !loading && !"true".equals(running) && address.loads(web.getUrl()))
                fail(getString(R.string.problem_no_answer));
        });
    }

    private void astray(String url) {
        String origin = Address.origin(url);
        fail(getString(R.string.problem_moved, origin == null ? url : origin));
        // Covered isn't gone: its scripts would run on, and a screen reader could still read it.
        WebView outside = web;
        main.post(() -> {
            if (outside == web) discard();
        });
    }

    private void fail(String why) {
        loading = false;
        failed = true;
        reason = why;
        main.removeCallbacks(unanswered);
        main.removeCallbacks(unstarted);
        if (web != null) web.stopLoading();
        showProblem();
        main.removeCallbacks(retry);
        if (started) main.postDelayed(retry, 30 * SECOND);
    }

    private void showProblem() {
        FrameLayout root = findViewById(R.id.root);
        boolean focused = problem == null || problem.hasFocus();
        if (problem != null) root.removeView(problem);
        problem = getLayoutInflater().inflate(R.layout.problem, root, false);
        problem.<TextView>findViewById(R.id.reason).setText(reason);
        problem.<TextView>findViewById(R.id.where).setText(address.link);
        Button again = problem.findViewById(R.id.retry);
        again.setOnClickListener(view -> {
            // A server may refuse at once, so say so for a moment first. The next failure draws this screen anew.
            again.setEnabled(false);
            again.setText(R.string.trying);
            main.removeCallbacks(retry);
            main.postDelayed(retry, SECOND);
        });
        problem.findViewById(R.id.settings).setOnClickListener(view -> settings());
        root.addView(problem);
        hideCovered();
        if (focused) problem.findViewById(R.id.retry).requestFocus();
        matchBars();
    }

    @SuppressLint("SetJavaScriptEnabled") // Home Assistant is a JavaScript app.
    private void build() {
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.page));
        WebSettings options = web.getSettings();
        options.setJavaScriptEnabled(true);
        options.setDomStorageEnabled(true);
        options.setAllowFileAccess(false);
        options.setAllowContentAccess(false);
        options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        options.setMediaPlaybackRequiresUserGesture(false); // The voice assistant answers aloud.
        options.setUserAgentString(options.getUserAgentString() + " SerrinApp/" + BuildConfig.VERSION_CODE);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Permissions());
        this.<FrameLayout>findViewById(R.id.page).addView(web);
    }

    private void discard() {
        if (microphone != null) microphone.deny();
        microphone = null;
        if (web == null) return;
        ((ViewGroup) web.getParent()).removeView(web);
        web.destroy();
        web = null;
    }

    private final class Pages extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri link = request.getUrl();
            if (address.owns(link.toString())) return false;
            boolean site = "https".equals(link.getScheme()) || "http".equals(link.getScheme());
            if (site && request.hasGesture()) browse(link);
            else if (site && request.isForMainFrame() && request.isRedirect()) astray(link.toString());
            return true;
        }

        /** Android doesn't ask about a form that is posted to another site, so that is stopped here. */
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            String url = request.getUrl().toString();
            if (!request.isForMainFrame() || address.owns(url)) return null;
            main.post(() -> {
                if (view == web) astray(url);
            });
            return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
        }

        /** The last check: a redirect of a posted form reaches neither of the others. */
        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) {
            ours(view, url);
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (!ours(view, url)) return;
            opened();
            expectStart(url);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!ours(view, url)) return;
            opened();
            if (fresh) view.clearHistory();
            fresh = false;
            follow(url);
            settleSoon();
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
            follow(url);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) fail(explain(error));
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (!request.isForMainFrame() || !address.owns(request.getUrl().toString())) return;
            int status = response.getStatusCode();
            fail(status == 404 ? getString(R.string.problem_not_found) : getString(R.string.problem_server, status));
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            if (view.getUrl() == null || error.getUrl().equals(address.link)) fail(getString(R.string.problem_certificate));
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view != web) return true;
            Log.w(TAG, "The page's process ended, crashed: " + detail.didCrash());
            discard();
            cover.setVisibility(View.VISIBLE);
            hideCovered();
            long now = SystemClock.elapsedRealtime();
            crashes = now - crashed < 10 * MINUTE ? crashes + 1 : 0;
            crashed = now;
            main.removeCallbacks(unanswered);
            main.removeCallbacks(unstarted);
            if (started) main.postDelayed(rebuild, Math.min(MINUTE, (SECOND << Math.min(crashes, 6)) - SECOND));
            return true;
        }
    }

    private String explain(WebResourceError error) {
        if (getSystemService(ConnectivityManager.class).getActiveNetwork() == null) return getString(R.string.problem_offline);
        switch (error.getErrorCode()) {
            case WebViewClient.ERROR_HOST_LOOKUP: return getString(R.string.problem_unknown_host);
            case WebViewClient.ERROR_CONNECT:
            case WebViewClient.ERROR_IO:
            case WebViewClient.ERROR_TIMEOUT: return getString(R.string.problem_no_answer);
            case WebViewClient.ERROR_FAILED_SSL_HANDSHAKE: return getString(R.string.problem_certificate);
            default: return getString(R.string.problem_other, error.getDescription());
        }
    }

    private void browse(Uri link) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, link).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (RuntimeException e) {
            Log.w(TAG, "No browser for a link", e);
        }
    }

    // Microphone

    private final class Permissions extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            boolean listening = Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE);
            if (!listening || !address.owns(request.getOrigin().toString())) {
                request.deny();
            } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                listen(request);
            } else {
                if (microphone != null) microphone.deny();
                microphone = request;
                requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, MICROPHONE);
            }
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (request == microphone) microphone = null;
        }
    }

    private static void listen(PermissionRequest request) {
        request.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (code != MICROPHONE || microphone == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) listen(microphone);
        else microphone.deny();
        microphone = null;
    }

    // Back

    private void back() {
        touched();
        if (web == null || problem != null || cover.getVisibility() == View.VISIBLE || !address.owns(web.getUrl())) leave();
        else ask(Page.BACK, handled -> {
            if (!"true".equals(handled)) backInHistory();
        });
    }

    private void backInHistory() {
        WebBackForwardList history = web.copyBackForwardList();
        int at = history.getCurrentIndex();
        String before = at > 0 ? history.getItemAtIndex(at - 1).getUrl() : null;
        if (before != null && address.owns(before) && !address.signIn(before)) web.goBack();
        else if (!address.starts(web.getUrl()) && !address.signIn(web.getUrl())) open();
        else leave();
    }

    private void leave() {
        if (HomeApp.active(this)) settings();
        else moveTaskToBack(true);
    }

    @Override
    @SuppressLint("GestureBackNavigation") // Only for Android 12 and older. Newer versions use the callback above.
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        back();
    }

    private void settings() {
        startActivity(new Intent(this, Settings.class));
    }

    // Following Home Assistant

    /** Runs a script, but only ever in Home Assistant's own page. A late answer from a page that is gone is dropped. */
    private void ask(String script, ValueCallback<String> answer) {
        WebView asked = web;
        if (asked == null || !address.owns(asked.getUrl())) return;
        asked.evaluateJavascript(script, value -> {
            if (asked == web) answer.onReceiveValue(value);
        });
    }

    private void follow(String url) {
        if (address.owns(url) && !address.signIn(url)) ask(Page.follow(address.kiosk(url)), done -> {});
    }

    /** Asks the page to compare its dashboard modules with Home Assistant's, then reads the answer. */
    private void compare() {
        if (web == null || problem != null) return;
        compared = SystemClock.elapsedRealtime();
        follow(web.getUrl());
        main.removeCallbacks(readAnswer);
        main.postDelayed(readAnswer, 3 * SECOND);
    }

    private void readAnswer() {
        ask(Page.CHANGED, changed -> {
            reloadDue = "true".equals(changed);
            reloadWhenIdle();
        });
    }

    private boolean mayReload() {
        return reloadDue && started && problem == null && !loading && (longAway || idle(MINUTE));
    }

    private void reloadWhenIdle() {
        if (mayReload()) ask(Page.TYPING, typing -> {
            // The page may have been slow to answer, so look again.
            if (!"false".equals(typing) || !mayReload()) return;
            longAway = false;
            reloadDue = false;
            Log.i(TAG, "The dashboard changed, reloading");
            expectAnswer();
            web.reload();
        });
    }

    private void tick() {
        main.postDelayed(tick, 5 * SECOND);
        matchBars();
        if (SystemClock.elapsedRealtime() - compared >= 5 * MINUTE) compare();
        else readAnswer(); // It may have taken the page a while to reach Home Assistant again.
        if (!update.checkedWithin(6 * HOUR)) update.check();
        int hour = LocalTime.now().getHour();
        // A Home app is never left, so it updates at night. Android then starts it again.
        if (hour >= 2 && hour < 5 && idle(10 * MINUTE) && HomeApp.active(this)) update.installQuietly();
    }

    private void offerUpdate() {
        int code = update.offered();
        if (offer != null && offered != code) offer.dismiss();
        // Not over a wall tablet nobody is using. The next touch comes back here.
        if (code == 0 || !resumed || offer != null || idle(MINUTE)) return;
        offered = code;
        offer = new AlertDialog.Builder(this)
            .setTitle(getString(R.string.update_title, getApplicationInfo().loadLabel(getPackageManager())))
            .setMessage(update.needsPermission() ? R.string.update_message_permission : R.string.update_message)
            .setPositiveButton(R.string.update_now, (dialog, button) -> update.begin(this, code))
            .setNegativeButton(R.string.later, (dialog, button) -> update.later(code))
            .setOnCancelListener(dialog -> update.later(code))
            .setOnDismissListener(dialog -> {
                offer = null;
                offerUpdate();
            })
            .show();
        offer.getButton(AlertDialog.BUTTON_POSITIVE).setAllCaps(false);
        offer.getButton(AlertDialog.BUTTON_NEGATIVE).setAllCaps(false);
    }
}
