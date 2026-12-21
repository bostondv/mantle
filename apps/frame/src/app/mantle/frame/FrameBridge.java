package app.mantle.frame;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Screen controls for the dashboard, exposed to the page as window.FrameKiosk:
 *   FrameKiosk.setBrightness(level)  0..1 for this window; any negative value returns to the system level.
 *                                    0 turns the backlight down as far as the panel allows; touch still works.
 *   FrameKiosk.setKeepAwake(on)      false lets Android's screen timeout apply (it may be "never").
 *   FrameKiosk.sleepScreen()         puts the screen truly to sleep (backlight off); a tap wakes it and the
 *                                    page gets a 'framewake' event. False when it can't (accessibility off).
 *   FrameKiosk.scheduleWake(atMs)    wakes the screen at that epoch ms (an alarm), for the end of the sleep schedule.
 *   FrameKiosk.resetServer()         asks the owner (on the frame) to connect to another server; nothing changes
 *                                    until they do.
 *   FrameKiosk.info()                JSON with the app version and features, for feature checks.
 * Only the connected server's origin can call any of these: the WebView never leaves that origin, and every
 * call is checked against the page it came from. Every page load resets the brightness and keep-awake controls,
 * so a reload never leaves the screen dark.
 */
class FrameBridge {
  static final String NAME = "FrameKiosk";

  private final MainActivity activity;
  private final WebView web;

  FrameBridge(MainActivity activity, WebView web) {
    this.activity = activity;
    this.web = web;
  }

  @JavascriptInterface
  public String info() {
    // Called on the bridge's own thread, so the page check is handed to the UI thread and waited for.
    FutureTask<Boolean> onServer = new FutureTask<>(this::fromServer);
    activity.runOnUiThread(onServer);
    try {
      if (!onServer.get(1, TimeUnit.SECONDS)) return "{}";
    } catch (InterruptedException | ExecutionException | TimeoutException e) {
      return "{}";
    }
    try {
      PackageInfo p = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
      return "{\"versionName\":\"" + p.versionName + "\",\"versionCode\":" + p.versionCode
          + ",\"sleep\":" + NavigationService.isConnected() + "}";
    } catch (PackageManager.NameNotFoundException e) {
      return "{}";
    }
  }

  @JavascriptInterface
  public void setBrightness(final float level) {
    activity.runOnUiThread(() -> {
      if (!fromServer()) return;
      WindowManager.LayoutParams lp = activity.getWindow().getAttributes();
      lp.screenBrightness = level < 0
          ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
          : Math.min(1f, level);
      activity.getWindow().setAttributes(lp);
    });
  }

  @JavascriptInterface
  public boolean sleepScreen() {
    if (!NavigationService.isConnected()) return false;
    activity.runOnUiThread(() -> {
      if (fromServer()) NavigationService.sleepScreen();
    });
    return true;
  }

  @JavascriptInterface
  public void scheduleWake(final double atMs) {
    activity.runOnUiThread(() -> {
      if (fromServer()) WakeReceiver.schedule(activity, (long) atMs);
    });
  }

  @JavascriptInterface
  public void setKeepAwake(final boolean on) {
    activity.runOnUiThread(() -> {
      if (!fromServer()) return;
      if (on) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
      else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    });
  }

  @JavascriptInterface
  public void resetServer() {
    activity.runOnUiThread(() -> {
      if (fromServer()) activity.confirmReset();
    });
  }

  /** Back to the defaults: system brightness, screen kept on. Call on the UI thread. */
  void reset() {
    WindowManager.LayoutParams lp = activity.getWindow().getAttributes();
    lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
    activity.getWindow().setAttributes(lp);
    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
  }

  /** Call on the UI thread: the page showing now is on the connected server. */
  private boolean fromServer() {
    ServerAddress server = activity.currentServer();
    boolean ok = server != null && server.contains(web.getUrl());
    if (!ok) Log.w(MainActivity.TAG, "Ignoring a kiosk call from outside the server");
    return ok;
  }
}
