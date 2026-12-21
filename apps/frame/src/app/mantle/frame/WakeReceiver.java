package app.mantle.frame;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.PowerManager;

/**
 * Turns the screen back on when the sleep schedule ends (FrameKiosk.scheduleWake). After
 * FrameKiosk.sleepScreen() Android is asleep and the page is paused, so the page can't wake itself:
 * an alarm fires this receiver, which holds a screen wake lock that turns the screen on. The window's
 * FLAG_KEEP_SCREEN_ON keeps it on after the lock is released, and the page gets 'framewake'.
 */
public class WakeReceiver extends BroadcastReceiver {
  private static final int REQUEST = 1;

  /** Replaces any earlier wake alarm with one at `atMs` (epoch ms). */
  static void schedule(Context context, long atMs) {
    AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
    PendingIntent wake = PendingIntent.getBroadcast(context, REQUEST,
        new Intent(context, WakeReceiver.class), PendingIntent.FLAG_UPDATE_CURRENT);
    if (Build.VERSION.SDK_INT >= 23) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMs, wake);
    else alarms.setExact(AlarmManager.RTC_WAKEUP, atMs, wake);
  }

  @Override
  @SuppressWarnings("deprecation")
  public void onReceive(Context context, Intent intent) {
    PowerManager power = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
    PowerManager.WakeLock lock = power.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK
        | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE, "frame:schedule-wake");
    lock.acquire(5_000);
  }
}
