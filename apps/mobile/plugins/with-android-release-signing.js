const { withAppBuildGradle } = require("expo/config-plugins");

const MARKER = "// omnyo-android-release-signing";

const RELEASE_SIGNING_CONFIG_BLOCK = `        ${MARKER}
        release {
            def keystorePath = System.getenv("OMNYO_ANDROID_KEYSTORE_PATH")
            def keystorePassword = System.getenv("OMNYO_ANDROID_KEYSTORE_PASSWORD")
            def releaseKeyAlias = System.getenv("OMNYO_ANDROID_KEY_ALIAS")
            def releaseKeyPassword = System.getenv("OMNYO_ANDROID_KEY_PASSWORD")
            if (keystorePath && keystorePassword && releaseKeyAlias && releaseKeyPassword) {
                def ksFile = file(keystorePath)
                if (!ksFile.exists()) {
                    throw new GradleException("OMNYO_ANDROID_KEYSTORE_PATH does not exist: " + keystorePath)
                }
                storeFile ksFile
                storePassword keystorePassword
                keyAlias releaseKeyAlias
                keyPassword releaseKeyPassword
            } else if (System.getenv("OMNYO_ANDROID_REQUIRE_RELEASE_SIGNING") == "1") {
                throw new GradleException("Missing required OMNYO_ANDROID_* release signing environment variables")
            }
        }`;

const RELEASE_SIGNING_ASSIGNMENT = `            ${MARKER}-bind
            def hasReleaseSigning = System.getenv("OMNYO_ANDROID_KEYSTORE_PATH") &&
                System.getenv("OMNYO_ANDROID_KEYSTORE_PASSWORD") &&
                System.getenv("OMNYO_ANDROID_KEY_ALIAS") &&
                System.getenv("OMNYO_ANDROID_KEY_PASSWORD")
            if (System.getenv("OMNYO_ANDROID_REQUIRE_RELEASE_SIGNING") == "1" && !hasReleaseSigning) {
                throw new GradleException("Release signing is required (OMNYO_ANDROID_REQUIRE_RELEASE_SIGNING=1)")
            }
            signingConfig hasReleaseSigning ? signingConfigs.release : signingConfigs.debug`;

function patchAndroidReleaseSigningGradle(contents) {
  if (contents.includes(MARKER)) {
    return contents;
  }

  const signingConfigsPattern =
    /(signingConfigs\s*\{\s*\n\s*debug\s*\{[\s\S]*?\n\s*\})/u;

  if (!signingConfigsPattern.test(contents)) {
    throw new Error(
      "with-android-release-signing: could not locate signingConfigs.debug in android/app/build.gradle",
    );
  }

  let updated = contents.replace(
    signingConfigsPattern,
    `$1\n${RELEASE_SIGNING_CONFIG_BLOCK}`,
  );

  const releaseSigningLinePattern =
    /(buildTypes\s*\{[\s\S]*?\n\s*release\s*\{[\s\S]*?)(\n\s*signingConfig\s+signingConfigs\.debug)/u;

  if (!releaseSigningLinePattern.test(updated)) {
    throw new Error(
      "with-android-release-signing: could not locate buildTypes.release signingConfig in android/app/build.gradle",
    );
  }

  updated = updated.replace(
    releaseSigningLinePattern,
    `$1\n${RELEASE_SIGNING_ASSIGNMENT}`,
  );

  return updated;
}

function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== "groovy") {
      throw new Error(
        `with-android-release-signing only supports Groovy build.gradle (got ${mod.modResults.language})`,
      );
    }

    mod.modResults.contents = patchAndroidReleaseSigningGradle(
      mod.modResults.contents,
    );

    return mod;
  });
}

withAndroidReleaseSigning.patchAndroidReleaseSigningGradle =
  patchAndroidReleaseSigningGradle;

module.exports = withAndroidReleaseSigning;
