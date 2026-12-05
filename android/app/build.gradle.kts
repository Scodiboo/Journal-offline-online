plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.ojt.journal"
    compileSdk = 35

    buildFeatures {
        buildConfig = true
    }

    defaultConfig {
        applicationId = "com.ojt.journal"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
    }

    flavorDimensions += "variant"
    productFlavors {
        create("student") {
            dimension = "variant"
            applicationId = "com.ojt.journal"
            resValue("string", "app_name", "OJT Digital Journal")
            buildConfigField("String", "START_PAGE", "\"index.html\"")
            buildConfigField("boolean", "ENABLE_ADS", "true")
        }
        create("admin") {
            dimension = "variant"
            applicationId = "com.ojt.journal.admin"
            versionNameSuffix = "-admin"
            resValue("string", "app_name", "OJT Journal Admin")
            buildConfigField("String", "START_PAGE", "\"admin.html\"")
            buildConfigField("boolean", "ENABLE_ADS", "false")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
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
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")

    // AdMob
    implementation("com.google.android.gms:play-services-ads:23.6.0")
}
