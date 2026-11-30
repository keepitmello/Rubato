#!/usr/bin/env bash
# The app icon must be square and opaque: the inner tile of the desktop icon, flattened.
# android-icon.png is that tile at 720 of 1024 px on the tile's edge colour: Android's launcher and
# splash masks keep the middle two thirds, and the curl's tail would fall outside a full-size tile.
generate_mobile_icon() {
  local source_dir="$1" work="$2"
  mkdir -p assets/rubato
  if ! command -v sips >/dev/null 2>&1; then
    # Windows (Git Bash): System.Drawing makes the same 720 px centre tile, flattened and 1024 px.
    local src dest android
    src="$(cygpath -w "$source_dir/assets/Rubato.png" 2>/dev/null || printf '%s' "$source_dir/assets/Rubato.png")"
    dest="$(cygpath -w "$PWD/assets/rubato/icon.png" 2>/dev/null || printf '%s' "$PWD/assets/rubato/icon.png")"
    android="$(cygpath -w "$PWD/assets/rubato/android-icon.png" 2>/dev/null || printf '%s' "$PWD/assets/rubato/android-icon.png")"
    powershell.exe -NoProfile -Command "Add-Type -AssemblyName System.Drawing
\$src = [System.Drawing.Image]::FromFile('$src')
\$out = New-Object System.Drawing.Bitmap 1024, 1024
\$g = [System.Drawing.Graphics]::FromImage(\$out)
\$g.Clear([System.Drawing.Color]::White)
\$g.InterpolationMode = 'HighQualityBicubic'
\$x = [int](((\$src.Width) - 720) / 2); \$y = [int](((\$src.Height) - 720) / 2)
\$g.DrawImage(\$src, (New-Object System.Drawing.Rectangle 0, 0, 1024, 1024), (New-Object System.Drawing.Rectangle \$x, \$y, 720, 720), 'Pixel')
\$out.Save('$dest', [System.Drawing.Imaging.ImageFormat]::Png)
\$a = New-Object System.Drawing.Bitmap 1024, 1024
\$ga = [System.Drawing.Graphics]::FromImage(\$a)
\$ga.Clear([System.Drawing.Color]::FromArgb(0x16, 0x18, 0x23))
\$ga.InterpolationMode = 'HighQualityBicubic'
\$ga.DrawImage(\$out, (New-Object System.Drawing.Rectangle 152, 152, 720, 720))
\$a.Save('$android', [System.Drawing.Imaging.ImageFormat]::Png)
\$ga.Dispose(); \$a.Dispose(); \$g.Dispose(); \$out.Dispose(); \$src.Dispose()" >/dev/null
    return
  fi
  sips -c 720 720 "$source_dir/assets/Rubato.png" --out "$work/tile.png" >/dev/null
  sips -z 1024 1024 -s format jpeg "$work/tile.png" --out "$work/tile.jpg" >/dev/null
  sips -s format png "$work/tile.jpg" --out assets/rubato/icon.png >/dev/null
  sips -z 720 720 assets/rubato/icon.png --out "$work/android-tile.png" >/dev/null
  sips -p 1024 1024 --padColor 161823 "$work/android-tile.png" --out assets/rubato/android-icon.png >/dev/null 2>&1
}
