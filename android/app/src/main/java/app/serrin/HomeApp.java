package app.serrin;

import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;

/** Lets the dashboard take the place of the device's Home screen. */
final class HomeApp {
    private static final Intent HOME = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME);

    static boolean offered(Context context) {
        return context.getPackageManager().getComponentEnabledSetting(alias(context)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED;
    }

    static boolean active(Context context) {
        ResolveInfo home = context.getPackageManager().resolveActivity(HOME, PackageManager.MATCH_DEFAULT_ONLY);
        return home != null && context.getPackageName().equals(home.activityInfo.packageName);
    }

    static void offer(Context context, boolean on) {
        context.getPackageManager().setComponentEnabledSetting(alias(context),
            on ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED : PackageManager.COMPONENT_ENABLED_STATE_DEFAULT,
            PackageManager.DONT_KILL_APP);
    }

    static void choose(Context context) {
        try {
            context.startActivity(new Intent(android.provider.Settings.ACTION_HOME_SETTINGS));
        } catch (ActivityNotFoundException e) {
            context.startActivity(HOME);
        }
    }

    private static ComponentName alias(Context context) {
        return new ComponentName(context, "app.serrin.Home");
    }

    private HomeApp() {}
}
