package expo.modules.t3nativecontrols

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/**
 * Rubato: opens Android's installer for a new APK the app downloaded from the paired desktop
 * (features/rubato-shell/androidUpdate.ts). The file sits in the app's cache, which expo-file-system's
 * FileProvider already shares; Android asks the person to confirm the install.
 */
class RubatoApkInstallerModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("RubatoApkInstaller")

    /** Whether this app may open the installer, a per-app switch since Android 8. */
    Function("canInstall") {
      Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()
    }

    /** The system page where the person allows this app to install updates. */
    Function("openInstallSetting") {
      val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    /** Opens the installer for the APK at `fileUri` (a file:// URI in the app's cache). */
    Function("install") { fileUri: String ->
      val file = File(Uri.parse(fileUri).path ?: fileUri)
      val uri = FileProvider.getUriForFile(context, "${context.packageName}.FileSystemFileProvider", file)
      val intent = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }
  }
}
