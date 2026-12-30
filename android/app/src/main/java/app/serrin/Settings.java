package app.serrin;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.Button;
import android.widget.Switch;
import android.widget.TextView;

/** The app's own settings. Everything about the dashboard itself lives in Home Assistant. */
public final class Settings extends Activity {
    private final Runnable changed = this::show;
    private Prefs prefs;
    private Update update;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.settings);
        Edges.clear(findViewById(android.R.id.content));
        prefs = new Prefs(this);
        update = Update.of(this);
        findViewById(R.id.address_row).setOnClickListener(view -> startActivity(new Intent(this, Setup.class)));
        findViewById(R.id.awake).setOnClickListener(view -> prefs.awake(((Switch) view).isChecked()));
        findViewById(R.id.home).setOnClickListener(view -> {
            boolean on = ((Switch) view).isChecked();
            HomeApp.offer(this, on);
            if (on) HomeApp.choose(this);
            show();
        });
        findViewById(R.id.home_status).setOnClickListener(view -> HomeApp.choose(this));
        findViewById(R.id.update).setOnClickListener(view -> {
            if (update.ready() != 0) update.begin(this, update.ready());
            else update.check();
        });
        this.<TextView>findViewById(R.id.version).setText(getString(R.string.version_value, BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE));
    }

    @Override
    protected void onStart() {
        super.onStart();
        update.watch(changed);
    }

    @Override
    protected void onResume() {
        super.onResume();
        show();
    }

    @Override
    protected void onStop() {
        update.unwatch(changed);
        super.onStop();
    }

    private void show() {
        Address address = prefs.address();
        this.<TextView>findViewById(R.id.address).setText(address == null ? getString(R.string.address_example) : address.link);
        this.<Switch>findViewById(R.id.awake).setChecked(prefs.awake());
        boolean offered = HomeApp.offered(this);
        this.<Switch>findViewById(R.id.home).setChecked(offered);
        boolean unfinished = offered && !HomeApp.active(this);
        TextView home = findViewById(R.id.home_status);
        home.setClickable(unfinished);
        home.setFocusable(unfinished);
        home.setText(unfinished
            ? getString(R.string.home_unfinished, getApplicationInfo().loadLabel(getPackageManager())) : getString(R.string.home_help));
        this.<TextView>findViewById(R.id.update_status).setText(update.describe(this));
        Button button = findViewById(R.id.update);
        button.setText(update.state() == Update.State.READY ? R.string.update_install : R.string.update_check);
        button.setEnabled(update.state() != Update.State.CHECKING && update.state() != Update.State.INSTALLING);
    }
}
