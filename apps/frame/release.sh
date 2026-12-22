#!/usr/bin/env bash
# Builds the APK to attach to a GitHub release, in build/release/: mantle-frame.apk and mantle-frame.apk.sha256.
# Needs the release key: MANTLE_KEYSTORE and MANTLE_KEYSTORE_PASSWORD. Steps: docs/releasing.md.
set -euo pipefail
cd "$(dirname "$0")"

: "${MANTLE_KEYSTORE:?Set MANTLE_KEYSTORE to the release keystore (docs/releasing.md)}"
if [ -n "${MANTLE_DEFAULT_URL:-}" ]; then
  echo "Unset MANTLE_DEFAULT_URL: a released app starts with an empty server address." >&2
  exit 1
fi

bash build.sh

ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
if [ -z "${JAVA_HOME:-}" ] && [ -d /opt/homebrew/opt/openjdk@17 ]; then
  export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
fi
if [ -n "${JAVA_HOME:-}" ]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
BT="${BUILD_TOOLS:-$ANDROID_HOME/build-tools/34.0.0}"

certs="$("$BT/apksigner" verify --print-certs build/frame.apk)"
if grep -q "CN=Android Debug" <<<"$certs"; then
  echo "This APK is signed with a debug key. Use the release key." >&2
  exit 1
fi

mkdir -p build/release
cp build/frame.apk build/release/mantle-frame.apk
(cd build/release && shasum -a 256 mantle-frame.apk > mantle-frame.apk.sha256)
echo "$certs" | grep "SHA-256"
cat build/release/mantle-frame.apk.sha256
