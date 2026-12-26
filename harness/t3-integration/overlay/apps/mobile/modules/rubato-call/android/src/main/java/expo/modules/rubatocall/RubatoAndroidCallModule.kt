package expo.modules.rubatocall

import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.view.WindowManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Android call lifecycle bridge for Rubato companion calls:
 * - Manages RubatoCallForegroundService so Android 11-16 keeps audio/mic active off-screen.
 * - Binds hardware volume keys to STREAM_VOICE_CALL during calls.
 * - Keeps the screen awake while CallScreen is visible.
 * - Exposes live AudioManager state for call audio diagnostics.
 */
class RubatoAndroidCallModule : Module() {
  private val context: Context?
    get() = appContext.reactContext ?: appContext.currentActivity

  private var serviceActive = false
  private var audioControlActive = false
  private var keepScreenOnActive = false

  private fun applyVolumeStream(active: Boolean) {
    audioControlActive = active
    val activity = appContext.currentActivity ?: return
    activity.runOnUiThread {
      activity.volumeControlStream = if (active) {
        AudioManager.STREAM_VOICE_CALL
      } else {
        AudioManager.USE_DEFAULT_STREAM_TYPE
      }
    }
  }

  private fun applyKeepScreenOn(active: Boolean) {
    keepScreenOnActive = active
    val activity = appContext.currentActivity ?: return
    activity.runOnUiThread {
      val window = activity.window ?: return@runOnUiThread
      if (active) {
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } else {
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("RubatoAndroidCall")

    Function("startCallService") { title: String ->
      val ctx = context ?: return@Function false
      val started = RubatoCallForegroundService.start(ctx, title)
      if (started) serviceActive = true
      started
    }

    Function("stopCallService") {
      serviceActive = false
      context?.let { RubatoCallForegroundService.stop(it) }
    }

    Function("setCallAudioControl") { active: Boolean ->
      applyVolumeStream(active)
    }

    Function("setKeepScreenOn") { active: Boolean ->
      applyKeepScreenOn(active)
    }

    Function("getAudioDiagnostics") {
      val ctx = context ?: return@Function null
      val audioManager = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return@Function null
      val commDevice = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audioManager.communicationDevice else null
      @Suppress("DEPRECATION")
      val speakerphoneOn = audioManager.isSpeakerphoneOn
      mapOf(
        "mode" to audioManager.mode,
        "isSpeakerphoneOn" to speakerphoneOn,
        "isMicrophoneMute" to audioManager.isMicrophoneMute,
        "communicationDeviceType" to commDevice?.type,
        "communicationDeviceName" to commDevice?.productName?.toString(),
        "voiceCallVolume" to audioManager.getStreamVolume(AudioManager.STREAM_VOICE_CALL),
        "voiceCallMaxVolume" to audioManager.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL),
        "musicVolume" to audioManager.getStreamVolume(AudioManager.STREAM_MUSIC),
        "musicMaxVolume" to audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC),
        "sdkInt" to Build.VERSION.SDK_INT,
      )
    }

    OnDestroy {
      if (serviceActive) {
        serviceActive = false
        context?.let { RubatoCallForegroundService.stop(it) }
      }
      if (audioControlActive) applyVolumeStream(false)
      if (keepScreenOnActive) applyKeepScreenOn(false)
    }
  }
}
