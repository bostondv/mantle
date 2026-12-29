# Releasing

Versions are [semantic](https://semver.org) (`MAJOR.MINOR.PATCH`): patch for fixes, minor for new features, major for
breaking changes. A release is a `vX.Y.Z` tag on `main` with notes, the signed wall frame app (`mantle-frame.apk`) and its SHA-256
checksum. Attach the app to every release, even when it hasn't changed, so that
`https://github.com/bostondv/mantle/releases/latest/download/mantle-frame.apk` always works.

## The signing key

Android only installs an update signed with the same key as the app it replaces. If the release key is lost, every
frame has to uninstall the app and pair again. Keep the key and its password out of the repository, and keep a
backup of both somewhere other than the computer that builds releases.

To create a key (once):

```sh
export MANTLE_KEYSTORE=/path/to/mantle-release.keystore
read -rs MANTLE_KEYSTORE_PASSWORD && export MANTLE_KEYSTORE_PASSWORD
keytool -genkeypair -keystore "$MANTLE_KEYSTORE" -storepass:env MANTLE_KEYSTORE_PASSWORD \
  -alias mantle -keyalg RSA -keysize 4096 -validity 36500 -dname "CN=Mantle"
```

## Steps

1. If `apps/frame` changed since the last release, raise `VERSION_CODE` by one and `VERSION_NAME`
   (`MAJOR.MINOR.PATCH`, the app's own number) in `apps/frame/build.sh`.
2. On an up-to-date, clean `main`, run `npm run verify`.
3. Build the app with `MANTLE_KEYSTORE` and `MANTLE_KEYSTORE_PASSWORD` set. The certificate digest it prints must
   match the one in the previous release's notes.
   ```sh
   npm run frame:release
   ```
4. Install `apps/frame/build/release/mantle-frame.apk` on a frame or an emulator, and check that it opens and connects.
5. Push `main`, wait for CI to pass, then publish:
   ```sh
   gh release create vX.Y.Z --target "$(git rev-parse HEAD)" --title "Mantle X.Y.Z" --notes-file notes.md \
     apps/frame/build/release/mantle-frame.apk apps/frame/build/release/mantle-frame.apk.sha256
   ```

The notes say what changed, which version of the wall frame app is attached, and the certificate digest.
