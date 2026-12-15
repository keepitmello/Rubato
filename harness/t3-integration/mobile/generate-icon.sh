#!/usr/bin/env bash
# The phone app's icons and Firebase app file: the same bytes on every machine, because both phones'
# update fingerprints hash them. icon.png is the centre 720 px tile of assets/Rubato.png, flattened and
# 1024 px; splash-icon.png is the native rounded glass squircle of assets/Rubato.png cropped to its
# alpha bounds at 1024 px RGBA; android-splash-icon.png places that squircle at 480 px centred on a
# transparent 1024 px canvas so it fits inside Android 12+'s circular 192 dp splash mask without
# clipping; android-icon.png is the trimmed inner tile at 720 px on its edge colour #131520 in a
# 1024 px canvas for the adaptive launcher icon; android-notification-icon.png is the icon's curl as
# one white stroke (the Live Activity mark), 96 px. They were made once on a Mac and are
# made again only when Rubato.png changes; a Windows-drawn copy differs byte for byte.
place_mobile_icons() {
  local source_dir="$1"
  mkdir -p assets/rubato
  cp "$source_dir/assets/mobile/icon.png" "$source_dir/assets/mobile/android-icon.png" \
    "$source_dir/assets/mobile/splash-icon.png" "$source_dir/assets/mobile/android-splash-icon.png" \
    "$source_dir/assets/mobile/android-notification-icon.png" assets/rubato/
  # Rubato's Firebase app for the Android build's FCM token (app.config.ts reads it with RUBATO_ANDROID).
  cp "$source_dir/assets/mobile/google-services.json" assets/rubato/
}
