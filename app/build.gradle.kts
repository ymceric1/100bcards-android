plugins {
    id("com.android.application")
}

android {
    namespace = "com.hundredbillion.cards"
    compileSdk = 34

    // 签名密钥固定：keystore/100bcards.jks（随仓库走），
    // 这样本机手工构建和 GitHub Actions 构建出来的 APK 证书一致，能互相覆盖升级。
    signingConfigs {
        create("stable") {
            storeFile = rootProject.file("keystore/100bcards.jks")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
    }

    defaultConfig {
        applicationId = "com.hundredbillion.cards"
        minSdk = 24
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    // 网页资源已经压过一遍（单文件 HTML 7.3MB），不要再让 aapt 二次压缩，避免运行时解压爆内存
    androidResources {
        noCompress += "html"
    }

    buildTypes {
        release {
            // 用固定的 stable 签名（keystore/100bcards.jks），保证后续版本能直接覆盖安装
            signingConfig = signingConfigs.getByName("stable")
            isMinifyEnabled = false
            isShrinkResources = false
        }
        debug {
            signingConfig = signingConfigs.getByName("stable")
        }
    }

    packaging {
        resources {
            excludes += setOf("META-INF/*.kotlin_module")
        }
    }

    lint {
        abortOnError = false
    }
}

// 没有任何依赖：只用 Android SDK 自带的 WebView，避免 androidx 带来的体积和签名麻烦
dependencies {
}
