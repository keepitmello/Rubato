package expo.modules.rubatovideo

import android.net.Uri
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

@UnstableApi
class RubatoVideoModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RubatoVideo")

    AsyncFunction("compress") { source: String, destination: String, promise: Promise ->
      val context = requireNotNull(appContext.reactContext)
      val output = Uri.parse(destination)
      require(output.scheme == "file")
      val item = EditedMediaItem.Builder(MediaItem.fromUri(source))
        .setEffects(Effects(emptyList(), listOf(Presentation.createForHeight(720))))
        .build()
      val encoder = DefaultEncoderFactory.Builder(context)
        .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(1_500_000).build())
        .build()
      Transformer.Builder(context)
        .setVideoMimeType(MimeTypes.VIDEO_H264)
        .setAudioMimeType(MimeTypes.AUDIO_AAC)
        .setEncoderFactory(encoder)
        .addListener(object : Transformer.Listener {
          override fun onCompleted(composition: Composition, exportResult: ExportResult) {
            promise.resolve(null)
          }

          override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
            promise.reject("ERR_VIDEO_EXPORT", "Could not compress video.", exportException)
          }
        })
        .build()
        .start(item, requireNotNull(output.path))
    }.runOnQueue(Queues.MAIN)
  }
}
