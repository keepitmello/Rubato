#!/usr/bin/env bash
# The app icon must be square and opaque: the inner tile of the desktop icon, flattened.
generate_mobile_icon() {
  local source_dir="$1" work="$2"
  mkdir -p assets/rubato
  sips -c 720 720 "$source_dir/assets/Rubato.png" --out "$work/tile.png" >/dev/null
  sips -z 1024 1024 -s format jpeg "$work/tile.png" --out "$work/tile.jpg" >/dev/null
  sips -s format png "$work/tile.jpg" --out assets/rubato/icon.png >/dev/null
}
