package app.serrin;

import android.app.Activity;
import android.os.Bundle;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;

/** Asks for the dashboard's address. */
public final class Setup extends Activity {
    private EditText field;
    private Update update;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.setup);
        Edges.clear(findViewById(android.R.id.content));
        field = findViewById(R.id.address);
        update = Update.of(this);
        Address address = new Prefs(this).address();
        if (state == null && address != null) field.setText(address.link);
        findViewById(R.id.save).setOnClickListener(view -> save());
        if (address != null) this.<Button>findViewById(R.id.save).setText(R.string.save);
        field.setOnEditorActionListener((view, action, event) -> {
            if (action != EditorInfo.IME_ACTION_GO) return false;
            save();
            return true;
        });
    }

    private void save() {
        try {
            Prefs prefs = new Prefs(this);
            Address before = prefs.address();
            Address after = Address.parse(field.getText().toString());
            prefs.address(after);
            if (before == null || !before.origin.equals(after.origin)) update.moved();
            setResult(RESULT_OK);
            finish();
        } catch (IllegalArgumentException e) {
            field.setError(getString(R.string.address_invalid));
            field.requestFocus();
        }
    }
}
