# mantle wall frame (`app.mantle.frame`)

A full-screen Android WebView that shows one mantle server on the wall frame. No server is built in. The first
launch asks for the server's address, checks that it is a mantle server, and then shows the pairing code.
Adapted from Wes Bos's Home HQ kiosk ([wesbos/photo-frame-dashboard](https://github.com/wesbos/photo-frame-dashboard),
`dashboard/kiosk`), with our package name and screen controls for the page. The adapted parts stay under its MIT
licence: see [third-party notices](../../THIRD_PARTY_NOTICES.md), which the APK carries as an asset.

Not part of the web build. Tested frame: VESWWE DP100 listing that reports `DP101` (Allwinner A133,
Android 10, WebView 113, 2 GB). Wes's notes for it: `docs/veswwe-dp101.md` in his repo.

## Install a released build

Download `mantle-frame.apk` from the [latest release](https://github.com/bostondv/mantle/releases/latest), then:

```sh
shasum -a 256 -c mantle-frame.apk.sha256    # optional, with the .sha256 file in the same folder
adb install -r mantle-frame.apk
```

A build you made yourself is signed with another key, so Android refuses to replace it with a released one.
Run `adb uninstall app.mantle.frame` first. That clears the saved server and session: connect and pair the
frame again, and repeat Boot into the dashboard if you used it.

## Build and install

Needs JDK 17, Android build-tools 34 and platform 34 (see the top of `build.sh`), and `adb`
(`brew install --cask android-platform-tools`).

```sh
npm run frame:build                 # apps/frame/build/frame.apk
npm run test -w @fd/frame           # the server address rules, run on this machine
npm run frame:install               # adb install -r
MANTLE_DEFAULT_URL=https://family.example.com npm run frame:build   # optional: pre-fills the setup screen
```

`MANTLE_DEFAULT_URL` is only the starting value of the address field, and it is empty by default. It must be
an origin with no path; `build.sh` refuses anything else.

Your own build is signed with `~/.android/debug.keystore`, or with `MANTLE_KEYSTORE` (see
[releasing](../../docs/releasing.md)). Keep that file: an update signed with another key won't
install over the old one, and uninstalling wipes the frame's session cookie and saved server.

## Upgrading from an earlier package

The package is `app.mantle.frame`. If you previously installed an older build under a different package name, it appears as a second app rather than an update:

1. Install `app.mantle.frame` next to the old app (`npm run frame:install`).
2. Connect it to the server and approve its pairing code (see Set up).
3. Uninstall the old app: `adb uninstall <old-package>`.

The old saved URL and session don't carry over. The `--es url` launch extra is gone: the server is only set
in the setup screen, so any app that can start this one can't point it at another server.
If the old app was the Home app, pick the new one under Boot into the dashboard after step 3.

## USB on the DP101

The frame has one USB-C port for power and data. Unplug its power supply and power it from the Mac
through a USB-C-to-A adapter and an A-to-C **data** cable; give it a minute to boot. Turn on Frameo →
Settings → About → Beta Program → ADB access, then accept the prompt on the frame.

## Set up

```sh
adb shell wm density 160    # the DP101 ships at 190, which cuts off the bottom; undo: wm density reset
```

The first launch opens **Connect this frame**:

1. Type the server's address. It is prefilled when the build had `MANTLE_DEFAULT_URL`.
2. Press **Continue**. The app asks the server for `/pair` and checks that it is mantle. If the address doesn't
   answer or isn't mantle, the screen says so and stays put.
3. The frame shows the pairing code. On a phone you are signed in on, open `/pair/approve` (or scan the code)
   and approve it as **Shared frame**. The code changes every 10 minutes; approve the one on screen.

The frame session lasts a year and survives reboots. Every later launch opens the dashboard at the saved server.

Address rules:

- `https://` always works. An address typed without a scheme is `https://`.
- `http://` only with **Self-hosted on my network** on, and only for a local address: `localhost`, `127.x.x.x`,
  `10.x.x.x` (the emulator's host is `10.0.2.2`), `172.16.x.x` to `172.31.x.x`, `192.168.x.x`, IPv6 loopback or
  unique local, or a `*.local` name.
- Only the origin is kept. A path, query or fragment is dropped. A user name and password are refused.

Changing the server: hold the top-left corner (96 dp square) for 5 s, or the page calls
`FrameKiosk.resetServer()`. Both ask first. **Back to dashboard** keeps the current server. Connecting to a
different server clears the frame's cookies.

Local dev over the cable (the Worker's local mode only answers on `localhost`, and `adb reverse` makes the
Mac's port reachable from the frame):

```sh
adb reverse tcp:5173 tcp:5173
```

Then in the setup screen type `http://localhost:5173` with **Self-hosted on my network** on.

Remote debugging (chrome://inspect) is off unless launched with `--ez debug true`.

### Boot into the dashboard

```sh
adb shell am start -n app.mantle.frame/.MainActivity --ez home true
adb shell cmd package set-home-activity app.mantle.frame/.Home
adb shell pm grant app.mantle.frame android.permission.WRITE_SECURE_SETTINGS
```

Undo: pick another Home app in Settings, then run the first command with `--ez home false`.

Then retire Frameo and the vendor updater (check `dumpsys wifi | grep -m1 mWifiInfo` says
`Supplicant state: COMPLETED` first, so Wi-Fi lives in Android and not only in Frameo). On the DP101
the Adups updater kept running while disabled; removing it for user 0 stops it:

```sh
adb shell pm list packages -s -e > frame-packages-backup.txt
adb shell pm disable-user --user 0 net.frameo.frame
adb shell pm disable-user --user 0 com.adups.fota
adb shell pm uninstall -k --user 0 com.adups.fota
```

After a reboot the Frameo logo shows, then the kiosk (about a minute of "Connect to Wi-Fi?" is
normal), then the dashboard. Undo:

```sh
adb shell cmd package install-existing com.adups.fota
adb shell pm enable com.adups.fota
adb shell pm enable net.frameo.frame
adb shell cmd package set-home-activity net.frameo.frame/.ui.activities.AWaitForDeferredInitCompleted
adb shell wm density reset
```

Hold two fingers still on the screen for 1.5 s for the menu (launcher, Settings, Wi-Fi, reload).
The optional **mantle navigation** accessibility service adds floating Back and Dashboard buttons
outside the kiosk.

## Screen controls for the page

The page sees `window.FrameKiosk` only inside this app:

| Call | Effect |
|---|---|
| `FrameKiosk.setBrightness(level)` | `0`..`1` for this window. `0` is as dark as the panel goes, and touch still works. A negative value returns to the system level |
| `FrameKiosk.setKeepAwake(on)` | `false` lets Android's screen timeout apply (on the DP101 it is "never") |
| `FrameKiosk.resetServer()` | Asks the owner on the frame whether to connect to another server. Nothing changes until they connect |
| `FrameKiosk.info()` | JSON string with `versionName`, `versionCode` and `sleep` |

Only the connected server can call these. The WebView never loads another origin: navigations to another
origin are refused, and scripts, images or frames from another origin get a refusal. Each call also checks that
the page showing is on the server. Every page load resets brightness and keep-awake, so a reload never leaves the
screen dark. The sleep and dim schedule itself belongs in the web app.

"Screen off" and the sleep schedule are a real Android sleep (backlight fully off) from kiosk 1.1: `FrameKiosk.sleepScreen()`
asks the accessibility service (NavigationService, already enabled for the nav bar) for `GLOBAL_ACTION_LOCK_SCREEN`, which
needs no system signature. On the DP101 a tap wakes the screen and there is no keyguard, so it wakes straight to the
dashboard; the app then sends the page a `framewake` event. For the schedule the page also calls
`FrameKiosk.scheduleWake(ms)`, an exact alarm (`WakeReceiver`) whose screen wake lock turns the screen back on when the
schedule ends. Without the service (or on kiosk 1.0) the page falls back to `setBrightness(0)` plus a black overlay.
