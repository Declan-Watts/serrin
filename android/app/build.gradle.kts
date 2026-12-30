import java.net.URLDecoder

plugins { id("com.android.application") }

// `bun run app` passes the household's settings in. Android Studio has none and gets a placeholder app.
fun household(name: String, otherwise: String) =
    providers.environmentVariable("SERRIN_APP_$name").orElse(otherwise).get()

android {
    namespace = "app.serrin"
    compileSdk = 36

    defaultConfig {
        applicationId = household("ID", "app.serrin.debug")
        minSdk = 26
        targetSdk = 36
        versionCode = household("CODE", "1").toInt()
        versionName = household("VERSION", "debug")
        // Java may misread accented letters in the environment, so the name arrives percent-encoded.
        manifestPlaceholders["name"] = URLDecoder.decode(household("NAME", "Serrin"), "UTF-8")
        // Only letters, digits and URL punctuation reach this line: tools/app.ts stores the parsed link.
        buildConfigField("String", "ADDRESS", "\"" + household("ADDRESS", "") + "\"")
    }

    buildFeatures { buildConfig = true }

    // The plugin would otherwise add Kotlin's library, ten times the size of the app.
    enableKotlin = false

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // tools/app.ts signs the release with the household's key, so Gradle never sees a password.
    lint { checkReleaseBuilds = false }
}

dependencies { testImplementation("junit:junit:4.13.2") }
