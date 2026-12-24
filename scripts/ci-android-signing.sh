#!/usr/bin/env bash
# CI only (.github/workflows/ci.yml, job `android`): writes the release key from the GitHub secrets to
# a temporary folder and points Gradle to it (ADHD_ANDROID_SIGNING, read by android/app/build.gradle).
# Prints a warning and sets nothing when the secrets are missing. Setup: docs/android.md.
set -euo pipefail

if [ -z "${KEYSTORE_BASE64:-}" ] || [ -z "${KEYSTORE_PASSWORD:-}" ]; then
  echo "::warning title=Android download not updated::Add the secrets ANDROID_KEYSTORE_BASE64 and ANDROID_KEYSTORE_PASSWORD (docs/android.md, Sign the GitHub downloads)."
  exit 0
fi

umask 077
dir="$RUNNER_TEMP/android-signing"
mkdir -p "$dir"
printf '%s' "$KEYSTORE_BASE64" | base64 -d > "$dir/release.jks"
printf 'storeFile=%s\nstorePassword=%s\nkeyAlias=adhdtools\nkeyPassword=%s\n' \
  "$dir/release.jks" "$KEYSTORE_PASSWORD" "$KEYSTORE_PASSWORD" > "$dir/signing.properties"
echo "ADHD_ANDROID_SIGNING=$dir/signing.properties" >> "$GITHUB_ENV"
echo "ready=true" >> "$GITHUB_OUTPUT"
