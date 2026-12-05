import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "com.mrsudarshan.jarvis"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.mrsudarshan.jarvis"
        minSdk = 24
        targetSdk = 34
        versionCode = 17
        versionName = "1.17"
    }

    val stableStore = rootProject.file(keystoreProps.getProperty("storeFile", "signing/jarvis-stable.jks"))

    signingConfigs {
        create("stable") {
            storeFile = stableStore
            storePassword = keystoreProps.getProperty("storePassword", "android")
            keyAlias = keystoreProps.getProperty("keyAlias", "androiddebugkey")
            keyPassword = keystoreProps.getProperty("keyPassword", "android")
        }
    }

    buildTypes {
        debug {
            if (stableStore.exists()) signingConfig = signingConfigs.getByName("stable")
        }
        release {
            isMinifyEnabled = false
            if (stableStore.exists()) signingConfig = signingConfigs.getByName("stable")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("androidx.core:core:1.12.0")
    // Gemini Live WebSocket (same library and version as Mayra)
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
