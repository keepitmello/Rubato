import AVFoundation
import ExpoModulesCore

public final class RubatoVideoModule: Module {
  public func definition() -> ModuleDefinition {
    Name("RubatoVideo")

    AsyncFunction("compress") { (source: URL, destination: URL) async throws -> Void in
      guard source.isFileURL, destination.isFileURL,
            let session = AVAssetExportSession(
              asset: AVURLAsset(url: source), presetName: AVAssetExportPresetMediumQuality
            ) else {
        throw CocoaError(.fileReadUnsupportedScheme)
      }
      try await session.export(to: destination, as: .mp4)
    }
  }
}
