// Ports upstream livekit/client-sdk-react-native#474 onto the installed @livekit/react-native
// Android sources without touching pnpm-lock.yaml (so the iPhone OTA fingerprint stays untouched).
//
// What PR #474 fixes for Android 12-16:
// 1. Upgrades com.github.davidliu:audioswitch to 039a35aefab7747c557242fa216c9ea11743b604
//    which ships CommDeviceAudioSwitch (Android 12+ getAvailableCommunicationDevices /
//    setCommunicationDevice) instead of the deprecated startBluetoothSco / isSpeakerphoneOn path.
// 2. Replaces AudioSwitchManager.java with the dedicated HandlerThread + synchronized stop/start +
//    generation-guarded version so rapid redials never drop audio or revert to the earpiece.
// 3. Calls audioManager.release() in LivekitReactNativeModule.invalidate() on React reload.
//
// Every write breaks pnpm hardlinks (atomic temp-file replace) so the shared pnpm store is never
// mutated, and the script is idempotent across repeated builds.
import { existsSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PATCHED_AUDIO_SWITCH_MANAGER = readFileSync(
  path.join(here, 'livekit-android', 'AudioSwitchManager.java'),
  'utf8',
);

export const OLD_AUDIOSWITCH_DEP = "api 'com.github.davidliu:audioswitch:89582c47c9a04c62f90aa5e57251af4800a62c9a'";
export const NEW_AUDIOSWITCH_DEP = "api 'com.github.davidliu:audioswitch:039a35aefab7747c557242fa216c9ea11743b604'";

const INVALIDATE_OLD =
  '    override fun invalidate() {\n        LiveKitReactNative.invalidate(reactApplicationContext)\n    }';
const INVALIDATE_NEW =
  '    override fun invalidate() {\n        audioManager.release()\n        LiveKitReactNative.invalidate(reactApplicationContext)\n    }';

/** Writes a file after breaking any pnpm hardlink so the global store is never modified. */
function writeDetached(filePath, content) {
  const tmp = `${filePath}.rubato-tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, 'utf8');
  try {
    renameSync(tmp, filePath);
  } catch {
    // Windows can refuse rename over an existing target; unlink first then rename.
    try {
      unlinkSync(filePath);
      renameSync(tmp, filePath);
    } catch (error) {
      try { unlinkSync(tmp); } catch {}
      throw error;
    }
  }
}

function resolveLiveKitPackageDir(mobileOrPackageDir) {
  const direct = path.join(mobileOrPackageDir, 'android', 'build.gradle');
  if (existsSync(direct)) return realpathSync(mobileOrPackageDir);
  const nested = path.join(mobileOrPackageDir, 'node_modules', '@livekit', 'react-native');
  if (existsSync(path.join(nested, 'android', 'build.gradle'))) return realpathSync(nested);
  throw new Error(`@livekit/react-native Android sources not found under ${mobileOrPackageDir}`);
}

/**
 * Patches the installed @livekit/react-native Android package in place (hardlink-safe, idempotent).
 * Returns `{ packageDir, changed: string[] }`.
 */
export function patchLiveKitAndroid(mobileOrPackageDir) {
  const packageDir = resolveLiveKitPackageDir(mobileOrPackageDir);
  const changed = [];

  // 1. android/build.gradle: bump audioswitch commit to PR #474's CommDeviceAudioSwitch build.
  const gradlePath = path.join(packageDir, 'android', 'build.gradle');
  const gradleRaw = readFileSync(gradlePath, 'utf8');
  const gradleNorm = gradleRaw.replaceAll('\r\n', '\n');
  if (gradleNorm.includes(NEW_AUDIOSWITCH_DEP)) {
    // already patched
  } else if (gradleNorm.includes(OLD_AUDIOSWITCH_DEP)) {
    writeDetached(gradlePath, gradleNorm.replace(OLD_AUDIOSWITCH_DEP, NEW_AUDIOSWITCH_DEP));
    changed.push('android/build.gradle');
  } else {
    throw new Error(`Unexpected audioswitch dependency in ${gradlePath}; check @livekit/react-native version`);
  }

  // 2. LivekitReactNativeModule.kt: release audioManager on React invalidation.
  const modulePath = path.join(
    packageDir,
    'android',
    'src',
    'main',
    'java',
    'com',
    'livekit',
    'reactnative',
    'LivekitReactNativeModule.kt',
  );
  const moduleRaw = readFileSync(modulePath, 'utf8');
  const moduleNorm = moduleRaw.replaceAll('\r\n', '\n');
  if (moduleNorm.includes(INVALIDATE_NEW)) {
    // already patched
  } else if (moduleNorm.includes(INVALIDATE_OLD)) {
    writeDetached(modulePath, moduleNorm.replace(INVALIDATE_OLD, INVALIDATE_NEW));
    changed.push('android/src/main/java/com/livekit/reactnative/LivekitReactNativeModule.kt');
  } else {
    throw new Error(`Unexpected invalidate() in ${modulePath}; check @livekit/react-native version`);
  }

  // 3. AudioSwitchManager.java: replace with PR #474's CommDeviceAudioSwitch + HandlerThread manager.
  const managerPath = path.join(
    packageDir,
    'android',
    'src',
    'main',
    'java',
    'com',
    'livekit',
    'reactnative',
    'audio',
    'AudioSwitchManager.java',
  );
  const managerRaw = readFileSync(managerPath, 'utf8');
  const managerNorm = managerRaw.replaceAll('\r\n', '\n');
  if (managerNorm === PATCHED_AUDIO_SWITCH_MANAGER) {
    // already patched
  } else if (managerNorm.includes('new AudioSwitch(') && !managerNorm.includes('CommDeviceAudioSwitch')) {
    writeDetached(managerPath, PATCHED_AUDIO_SWITCH_MANAGER);
    changed.push('android/src/main/java/com/livekit/reactnative/audio/AudioSwitchManager.java');
  } else {
    throw new Error(`Unexpected AudioSwitchManager.java in ${managerPath}; check @livekit/react-native version`);
  }

  return { packageDir, changed };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const target = process.argv[2] ?? process.cwd();
  const result = patchLiveKitAndroid(target);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
