package expo.modules.rubatocall

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps Android companion calls alive when the user switches apps or turns the screen off.
 * Android 11-16 suspends microphone capture and background WebRTC playback for processes without
 * a microphone/mediaPlayback foreground service.
 */
class RubatoCallForegroundService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }
    val title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: DEFAULT_TITLE
    ensureChannel()
    val notification = buildNotification(title)
    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, resolveForegroundServiceType())
    } catch (_: Throwable) {
      stopSelf()
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  private fun resolveForegroundServiceType(): Int {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return 0
    var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
    if (
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
      ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    ) {
      types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    }
    return types
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      CHANNEL_NAME,
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      description = CHANNEL_DESCRIPTION
      setShowBadge(false)
      setSound(null, null)
    }
    manager.createNotificationChannel(channel)
  }

  private fun buildNotification(title: String): Notification {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val pendingIntent = launchIntent?.let {
      PendingIntent.getActivity(
        this,
        0,
        it,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
    }
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.stat_sys_phone_call)
      .setContentTitle(title)
      .setContentText("Call in progress")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setOngoing(true)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .apply { if (pendingIntent != null) setContentIntent(pendingIntent) }
      .build()
  }

  companion object {
    private const val CHANNEL_ID = "rubato_call_ongoing"
    private const val CHANNEL_NAME = "Companion calls"
    private const val CHANNEL_DESCRIPTION = "Shows while a companion voice call is active"
    private const val NOTIFICATION_ID = 47_109
    private const val ACTION_START = "expo.modules.rubatocall.ACTION_START"
    private const val ACTION_STOP = "expo.modules.rubatocall.ACTION_STOP"
    private const val EXTRA_TITLE = "title"
    private const val DEFAULT_TITLE = "Rubato"

    fun start(context: Context, title: String): Boolean {
      val intent = Intent(context, RubatoCallForegroundService::class.java)
        .setAction(ACTION_START)
        .putExtra(EXTRA_TITLE, title)
      return try {
        ContextCompat.startForegroundService(context, intent)
        true
      } catch (_: Throwable) {
        false
      }
    }

    fun stop(context: Context) {
      try {
        context.stopService(Intent(context, RubatoCallForegroundService::class.java))
      } catch (_: Throwable) {
      }
    }
  }
}
