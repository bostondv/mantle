package app.mantle.frame;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayInputStream;

/**
 * Full-screen kiosk WebView for the mantle wall frame. Adapted from wesbos/photo-frame-dashboard (dashboard/kiosk).
 * The adapted parts stay under the MIT License, Copyright (c) 2026 Wes Bos: see THIRD_PARTY_NOTICES.md at the
 * repository root (also in the APK as assets/THIRD_PARTY_NOTICES.md).
 * - First launch (no server saved): a native setup screen asks for the server's address. It is checked
 *   (SetupScreen, ServerCheck, ServerAddress), saved, and the frame loads that server's pairing page.
 * - The WebView stays on the saved server's origin: other addresses are refused, and so is the FrameKiosk bridge.
 * - Immersive mode hides the status + navigation bars (true 1280x800).
 * - Controls: hold two fingers still on the screen for 1.5s for launcher/settings/Wi-Fi/reload. Hold the top-left
 *   corner for 5s to connect to another server (asks first; FrameKiosk.resetServer() does the same).
 * - Offline: a failed page load shows a native screen instead of WebView's error page (which prints the full URL,
 *   including any token in it). With no Wi-Fi it offers Wi-Fi settings.
 * - Screen controls for the page (brightness, keep awake, sleep): see FrameBridge.
 * - Remote debugging is OFF unless launched with the debug extra (every app on this device gets root, so the
 *   devtools socket should only exist while actively debugging):
 *     adb shell am start -n app.mantle.frame/.MainActivity --ez debug true
 * - Offer the kiosk as a Home app (--ez home false undoes it), then pick it:
 *     adb shell am start -n app.mantle.frame/.MainActivity --ez home true
 *     adb shell cmd package set-home-activity app.mantle.frame/.Home
 */
public class MainActivity extends Activity {
  static final String TAG = "MantleFrame";
  static final String PREFS = "kiosk";
  static final String PREF_SERVER = "server";
  static final long EXIT_HOLD_MS = 1500;
  static final long RESET_HOLD_MS = 5000;
  static final int RESET_CORNER_DP = 96;
  static final long RETRY_MS = 5000;
  static final long STALL_MS = 15000;
  static final long NAV_CHECK_MS = 5000;
  static final long NAV_REBIND_MS = 1000;
  static final float EXIT_SLOP_PX = 60;

  private WebView web;
  private FrameBridge bridge;
  private SetupScreen setup;
  private volatile ServerAddress server; // read by the WebView's request thread too
  private final Handler handler = new Handler(Looper.getMainLooper());
  // Not cleared in onDestroy, so a navigation rebind that has started always finishes.
  private final Handler rebindHandler = new Handler(Looper.getMainLooper());
  private final int[] exitIds = new int[2];
  private final float[] exitX = new float[2];
  private final float[] exitY = new float[2];
  private boolean exitArmed;
  private int resetId;
  private float resetX, resetY;
  private boolean resetArmed;
  private String retryUrl;
  private boolean pageFailed;
  private LinearLayout offline;
  private TextView offlineTitle, offlineText;

  private final Runnable retry = new Runnable() {
    @Override
    public void run() {
      if (retryUrl == null) return;
      web.loadUrl(retryUrl);
      // A retry started while Wi-Fi is joining can hang for about a minute with no error and no
      // finish, so no further retry is posted. Start a new one if it is still pending.
      handler.removeCallbacks(stall);
      handler.postDelayed(stall, STALL_MS);
    }
  };

  private final Runnable stall = new Runnable() {
    @Override
    public void run() {
      if (retryUrl == null || offline.getVisibility() != View.VISIBLE) return;
      Log.w(TAG, "Retry still pending after " + STALL_MS + " ms, starting a new one");
      retry.run();
    }
  };

  // On frames that start Wi-Fi after boot, the error screen is up when Wi-Fi connects. Retry then,
  // and correct the "Connect to Wi-Fi?" text, instead of waiting for the next error.
  private final BroadcastReceiver networkChange = new BroadcastReceiver() {
    @Override
    public void onReceive(Context context, Intent intent) {
      if (retryUrl == null || offline.getVisibility() != View.VISIBLE || !wifiConnected()) return;
      Log.i(TAG, "Wi-Fi connected, retrying now");
      showOffline();
      handler.removeCallbacks(retry);
      handler.removeCallbacks(stall);
      handler.post(retry);
    }
  };

  private final Runnable showControls = new Runnable() {
    @Override
    public void run() {
      exitArmed = false;
      Log.i(TAG, "Two-finger hold: opening controls");
      new AlertDialog.Builder(MainActivity.this)
          .setTitle("mantle frame")
          .setItems(new String[] {"Open launcher", "Android settings", "Wi-Fi settings", "Reload dashboard"},
              (dialog, which) -> {
                if (which == 0) openLauncher();
                else if (which == 1) startActivity(new Intent(Settings.ACTION_SETTINGS));
                else if (which == 2) openWifiSettings();
                else web.reload();
              })
          .setNegativeButton("Back to dashboard", null).show();
    }
  };

  private final Runnable resetHeld = new Runnable() {
    @Override
    public void run() {
      resetArmed = false;
      Log.i(TAG, "Corner hold: asking about another server");
      confirmReset();
    }
  };

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    applyDebugFlag(getIntent());
    applyHomeFlag(getIntent());
    keepNavigationEnabled();
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        | WindowManager.LayoutParams.FLAG_FULLSCREEN);

    server = savedServer();
    web = new WebView(this);
    WebSettings s = web.getSettings();
    // the server's gate recognises the frame by this suffix: an unpaired frame goes to /pair, not /signin
    s.setUserAgentString(s.getUserAgentString() + " MantleFrame/1");
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setUseWideViewPort(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    bridge = new FrameBridge(this, web);
    web.addJavascriptInterface(bridge, FrameBridge.NAME);
    // Only the connected server's pages load here. Any other address is refused, so the bridge is only ever
    // reached from the server. A failed main-frame load retries and covers the error page with the offline screen.
    web.setWebViewClient(new WebViewClient() {
      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return refuseOtherOrigin(request.getUrl().toString());
      }

      @Override
      @SuppressWarnings("deprecation")
      public boolean shouldOverrideUrlLoading(WebView view, String url) {
        return refuseOtherOrigin(url);
      }

      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        // A script, image or frame from another origin never loads, so nothing foreign runs next to the bridge.
        if (!isForeignRequest(request)) return null;
        Log.w(TAG, "Blocked a request to another origin");
        WebResourceResponse refused =
            new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
        refused.setStatusCodeAndReasonPhrase(403, "Blocked");
        return refused;
      }

      @Override
      public void onPageStarted(WebView view, String url, Bitmap icon) {
        pageFailed = false;
        bridge.reset();
      }

      @Override
      public void onPageCommitVisible(WebView view, String url) {
        // The retry reached the server and is drawing; let a slow page finish.
        handler.removeCallbacks(stall);
      }

      @Override
      public void onPageFinished(WebView view, String url) {
        if (!pageFailed) {
          offline.setVisibility(View.GONE);
          handler.removeCallbacks(stall);
        }
      }

      @Override
      @SuppressWarnings("deprecation")
      public void onReceivedError(WebView view, int code, String desc, String failingUrl) {
        Log.w(TAG, "Load failed (" + desc + "), retrying in " + RETRY_MS + " ms");
        pageFailed = true;
        showOffline();
        retryUrl = server == null ? null : server.contains(failingUrl) ? failingUrl : server.homeUrl();
        handler.removeCallbacks(retry);
        handler.removeCallbacks(stall);
        handler.postDelayed(retry, RETRY_MS);
      }
    });

    setup = new SetupScreen(this, new SetupScreen.Listener() {
      @Override
      public void onConnect(String address, boolean selfHosted) {
        connect(address, selfHosted);
      }

      @Override
      public void onCancel() {
        hideSetup();
      }
    });
    setup.setVisibility(View.GONE);
    FrameLayout root = new FrameLayout(this);
    root.addView(web);
    root.addView(buildOffline());
    root.addView(setup);
    setContentView(root);

    @SuppressWarnings("deprecation")
    IntentFilter connectivity = new IntentFilter(ConnectivityManager.CONNECTIVITY_ACTION);
    registerReceiver(networkChange, connectivity);
    registerReceiver(screenOn, new IntentFilter(Intent.ACTION_SCREEN_ON));

    if (server == null) {
      showSetup(false);
    } else {
      String url = viewUrl(getIntent());
      web.loadUrl(url != null ? url : server.homeUrl());
    }
  }

  /** The screen woke (a tap after FrameKiosk.sleepScreen): tell the page so it leaves its idle stages. */
  private final BroadcastReceiver screenOn = new BroadcastReceiver() {
    @Override
    public void onReceive(Context context, Intent intent) {
      if (web != null) web.evaluateJavascript("window.dispatchEvent(new Event('framewake'))", null);
    }
  };

  @Override
  protected void onResume() {
    super.onResume();
    NavigationService.setDashboardVisible(true);
  }

  @Override
  protected void onPause() {
    cancelExit();
    cancelReset();
    NavigationService.setDashboardVisible(false);
    super.onPause();
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    applyDebugFlag(intent);
    applyHomeFlag(intent);
    String url = viewUrl(intent);
    if (url != null) {
      handler.removeCallbacks(retry);
      handler.removeCallbacks(stall);
      retryUrl = url;
      web.loadUrl(url);
    }
  }

  /** The connected server, or null until setup has connected one. */
  ServerAddress currentServer() {
    return server;
  }

  /** A VIEW link is shown only when it is on the connected server. It never changes which server the frame uses. */
  private String viewUrl(Intent intent) {
    String data = intent.getDataString();
    if (data == null || server == null) return null;
    if (!server.contains(data)) {
      Log.w(TAG, "Ignored a link to another origin");
      return null;
    }
    return data;
  }

  /** The server saved by setup, or null on first launch or if the saved value no longer parses. */
  private ServerAddress savedServer() {
    String saved = getSharedPreferences(PREFS, MODE_PRIVATE).getString(PREF_SERVER, null);
    if (saved == null) return null;
    try {
      return ServerAddress.parse(saved, true);
    } catch (ServerAddress.Invalid e) {
      Log.w(TAG, "Saved server is not valid, setup again");
      return null;
    }
  }

  /** True when a navigation was refused: the WebView stays on the connected server's origin. */
  private boolean refuseOtherOrigin(String url) {
    if (server != null && server.contains(url)) return false;
    Log.w(TAG, "Refused a navigation to another origin");
    return true;
  }

  /** An http(s) request that is not the main page, to an origin other than the connected server's. */
  private boolean isForeignRequest(WebResourceRequest request) {
    if (request.isForMainFrame()) return false;
    String scheme = request.getUrl().getScheme();
    boolean web = "http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme);
    return web && (server == null || !server.contains(request.getUrl().toString()));
  }

  /** Setup's Continue: a bad address is refused at once, otherwise the server is checked off the UI thread. */
  private void connect(String typed, boolean selfHosted) {
    final ServerAddress candidate;
    try {
      candidate = ServerAddress.parse(typed, selfHosted);
    } catch (ServerAddress.Invalid e) {
      setup.showError(e.getMessage());
      return;
    }
    setup.setChecking();
    new Thread(() -> {
      int result = ServerCheck.run(candidate);
      handler.post(() -> finishConnect(candidate, result));
    }, "mantle-connect").start();
  }

  private void finishConnect(ServerAddress candidate, int result) {
    if (result == ServerCheck.UNREACHABLE) {
      setup.showError("Can't reach a server at that address. Check the address and the Wi-Fi, then try again.");
      return;
    }
    if (result == ServerCheck.NOT_MANTLE) {
      setup.showError("That address answers, but it isn't a mantle server.");
      return;
    }
    if (server == null || !server.origin().equals(candidate.origin())) {
      // Another server: the session cookies from the last one don't belong to this frame any more.
      CookieManager.getInstance().removeAllCookies(null);
    }
    server = candidate;
    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(PREF_SERVER, candidate.origin()).apply();
    Log.i(TAG, "Connected to a mantle server");
    handler.removeCallbacks(retry);
    handler.removeCallbacks(stall);
    retryUrl = null;
    hideSetup();
    web.loadUrl(candidate.pairUrl());
  }

  /** Opens setup. canCancel offers "Back to dashboard", which keeps the connected server. */
  private void showSetup(boolean canCancel) {
    setup.show(server != null ? server.origin() : BuildConfig.DEFAULT_SERVER, canCancel);
    offline.setVisibility(View.GONE);
    web.setVisibility(View.GONE);
    setup.setVisibility(View.VISIBLE);
  }

  private void hideSetup() {
    setup.setVisibility(View.GONE);
    web.setVisibility(View.VISIBLE);
  }

  /** Asks before setup opens over the dashboard (the corner hold, or FrameKiosk.resetServer). */
  void confirmReset() {
    cancelExit();
    cancelReset();
    new AlertDialog.Builder(this)
        .setTitle("Connect this frame to a server")
        .setMessage("The setup screen opens. The dashboard stays as it is until you connect to a server.")
        .setPositiveButton("Set up", (dialog, which) -> showSetup(true))
        .setNegativeButton("Not now", null)
        .show();
  }

  private int dp(float v) {
    return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
  }

  private View buildOffline() {
    offline = new LinearLayout(this);
    offline.setOrientation(LinearLayout.VERTICAL);
    offline.setGravity(Gravity.CENTER);
    offline.setBackgroundColor(Color.rgb(17, 17, 17));
    offline.setVisibility(View.GONE);
    offline.setClickable(true); // keep taps off the error page underneath

    offlineTitle = new TextView(this);
    offlineTitle.setTextColor(Color.WHITE);
    offlineTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 40);
    offlineTitle.setGravity(Gravity.CENTER);
    offline.addView(offlineTitle);

    offlineText = new TextView(this);
    offlineText.setTextColor(Color.rgb(170, 170, 170));
    offlineText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
    offlineText.setGravity(Gravity.CENTER);
    offlineText.setPadding(dp(24), dp(12), dp(24), dp(28));
    offline.addView(offlineText);

    Button wifi = new Button(this);
    wifi.setText("Open Wi-Fi settings");
    wifi.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
    wifi.setPadding(dp(32), dp(16), dp(32), dp(16));
    wifi.setOnClickListener(v -> openWifiSettings());
    offline.addView(wifi, new LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
    return offline;
  }

  private boolean wifiConnected() {
    ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
    @SuppressWarnings("deprecation")
    NetworkInfo n = cm != null ? cm.getNetworkInfo(ConnectivityManager.TYPE_WIFI) : null;
    return n != null && n.isConnected();
  }

  private void showOffline() {
    if (wifiConnected()) {
      offlineTitle.setText("Can't reach the dashboard");
      offlineText.setText("Wi-Fi is connected. Retrying every few seconds.");
    } else {
      offlineTitle.setText("Connect to Wi-Fi?");
      offlineText.setText("The frame isn't on Wi-Fi. The dashboard comes back by itself once it is.");
    }
    offline.setVisibility(View.VISIBLE);
  }

  private void openWifiSettings() {
    try {
      startActivity(new Intent(Settings.ACTION_WIFI_SETTINGS));
    } catch (Exception e) {
      Log.w(TAG, "No Wi-Fi settings screen, opening Settings", e);
      startActivity(new Intent(Settings.ACTION_SETTINGS));
    }
  }

  /**
   * Some frames (PF1007L) run a vendor BackgroundManagerService that drops the navigation service
   * after the kiosk is updated or force-stopped, leaving no way back from Settings. If the owner
   * opted in by granting WRITE_SECURE_SETTINGS, put the service back on the enabled list:
   *   adb shell pm grant app.mantle.frame android.permission.WRITE_SECURE_SETTINGS
   * Android 6 also leaves the service listed but unbound after the kiosk's process is killed (the
   * Denver PFF-1015's low-RAM mode kills it on every app switch), so rebind it if it isn't running.
   */
  private void keepNavigationEnabled() {
    if (checkSelfPermission("android.permission.WRITE_SECURE_SETTINGS") != PackageManager.PERMISSION_GRANTED) return;
    String cur = Settings.Secure.getString(getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
    String others = withoutNavigation(cur);
    if (!isNavigationListed(cur)) {
      setNavigationServices(others.isEmpty() ? navigationService() : others + ":" + navigationService());
      Log.i(TAG, "Re-enabled navigation service");
      return;
    }
    // Some firmware keeps the selected service but resets only the master switch at boot.
    int enabled = Settings.Secure.getInt(getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, 0);
    if (enabled != 1) {
      setAccessibilityEnabled();
      return;
    }
    handler.postDelayed(() -> {
      if (NavigationService.isConnected()) return;
      // Writing the same list doesn't notify Android, so take the service off and put it back.
      setNavigationServices(others);
      rebindHandler.postDelayed(() -> setNavigationServices(cur), NAV_REBIND_MS);
      Log.i(TAG, "Navigation service listed but not running, rebinding");
    }, NAV_CHECK_MS);
  }

  private String navigationService() {
    return getPackageName() + "/" + NavigationService.class.getName();
  }

  private boolean isNavigationEntry(String entry) {
    return new ComponentName(this, NavigationService.class).equals(ComponentName.unflattenFromString(entry));
  }

  private boolean isNavigationListed(String services) {
    if (services == null) return false;
    for (String entry : services.split(":")) {
      if (isNavigationEntry(entry)) return true;
    }
    return false;
  }

  /** The enabled services list without the navigation service. */
  private String withoutNavigation(String services) {
    if (services == null) return "";
    StringBuilder rest = new StringBuilder();
    for (String entry : services.split(":")) {
      if (entry.isEmpty() || isNavigationEntry(entry)) continue;
      if (rest.length() > 0) rest.append(':');
      rest.append(entry);
    }
    return rest.toString();
  }

  private void setNavigationServices(String services) {
    try {
      Settings.Secure.putString(getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, services);
      if (Settings.Secure.getInt(getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, 0) != 1) {
        Settings.Secure.putString(getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, "1");
      }
    } catch (SecurityException e) {
      Log.w(TAG, "Could not update navigation service", e);
    }
  }

  /** Master switch only: a correct services list is left untouched. */
  private void setAccessibilityEnabled() {
    try {
      Settings.Secure.putString(getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, "1");
    } catch (SecurityException e) {
      Log.w(TAG, "Could not update accessibility master switch", e);
    }
  }

  private void openLauncher() {
    Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME);
    for (ResolveInfo info : getPackageManager().queryIntentActivities(home, 0)) {
      String pkg = info.activityInfo.packageName;
      if (pkg.equals(getPackageName()) || pkg.equals("com.android.settings")) continue;
      startActivity(new Intent(home).setComponent(new ComponentName(pkg, info.activityInfo.name)));
      return;
    }
    startActivity(new Intent(Settings.ACTION_SETTINGS));
  }

  @Override
  protected void onDestroy() {
    unregisterReceiver(networkChange);
    unregisterReceiver(screenOn);
    handler.removeCallbacksAndMessages(null);
    if (web != null) web.destroy();
    super.onDestroy();
  }

  /** Remote debugging only when explicitly requested; any normal launch turns it back off. */
  private void applyDebugFlag(Intent intent) {
    boolean debug = intent != null && intent.getBooleanExtra("debug", false);
    WebView.setWebContentsDebuggingEnabled(debug);
    Log.i(TAG, "WebView remote debugging " + (debug ? "ON" : "off"));
  }

  /** Turns the Home alias on or off. The shell can't enable a component of a release app. */
  private void applyHomeFlag(Intent intent) {
    if (intent == null || !intent.hasExtra("home")) return;
    boolean home = intent.getBooleanExtra("home", false);
    getPackageManager().setComponentEnabledSetting(new ComponentName(this, getPackageName() + ".Home"),
        home ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED : PackageManager.COMPONENT_ENABLED_STATE_DEFAULT,
        PackageManager.DONT_KILL_APP);
    Log.i(TAG, "Home alias " + (home ? "on" : "off"));
  }

  /**
   * Watches for the two-finger menu hold and the corner hold (5 s, top-left, to connect to another server).
   * All touches still go to the page.
   */
  @Override
  public boolean dispatchTouchEvent(MotionEvent e) {
    switch (e.getActionMasked()) {
      case MotionEvent.ACTION_DOWN:
        if (server != null && web.getVisibility() == View.VISIBLE
            && e.getX() < dp(RESET_CORNER_DP) && e.getY() < dp(RESET_CORNER_DP)) {
          resetId = e.getPointerId(0);
          resetX = e.getX();
          resetY = e.getY();
          resetArmed = true;
          handler.removeCallbacks(resetHeld);
          handler.postDelayed(resetHeld, RESET_HOLD_MS);
        }
        break;
      case MotionEvent.ACTION_POINTER_DOWN:
        cancelReset();
        if (e.getPointerCount() == 2) {
          for (int i = 0; i < 2; i++) {
            exitIds[i] = e.getPointerId(i);
            exitX[i] = e.getX(i);
            exitY[i] = e.getY(i);
          }
          exitArmed = true;
          handler.removeCallbacks(showControls);
          handler.postDelayed(showControls, EXIT_HOLD_MS);
        } else {
          cancelExit(); // 3+ fingers
        }
        break;
      case MotionEvent.ACTION_MOVE:
        if (resetArmed) {
          int idx = e.findPointerIndex(resetId);
          if (idx < 0 || Math.hypot(e.getX(idx) - resetX, e.getY(idx) - resetY) > EXIT_SLOP_PX) cancelReset();
        }
        if (exitArmed) {
          for (int i = 0; i < 2; i++) {
            int idx = e.findPointerIndex(exitIds[i]);
            if (idx < 0 || Math.hypot(e.getX(idx) - exitX[i], e.getY(idx) - exitY[i]) > EXIT_SLOP_PX) {
              cancelExit();
              break;
            }
          }
        }
        break;
      case MotionEvent.ACTION_POINTER_UP:
      case MotionEvent.ACTION_UP:
      case MotionEvent.ACTION_CANCEL:
        cancelExit();
        cancelReset();
        break;
      default:
        break;
    }
    return super.dispatchTouchEvent(e);
  }

  private void cancelExit() {
    if (!exitArmed) return;
    exitArmed = false;
    handler.removeCallbacks(showControls);
  }

  private void cancelReset() {
    if (!resetArmed) return;
    resetArmed = false;
    handler.removeCallbacks(resetHeld);
  }

  @Override
  public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (hasFocus) hideSystemUi();
  }

  private void hideSystemUi() {
    getWindow().getDecorView().setSystemUiVisibility(
        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_FULLSCREEN
            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
  }

  @Override
  public void onBackPressed() {
    if (setup.getVisibility() == View.VISIBLE) {
      // Back leaves setup only when there is a dashboard to go back to, and not while a check is running.
      if (setup.canCancel() && !setup.isChecking()) hideSetup();
      return;
    }
    if (web.canGoBack()) web.goBack();
  }
}
