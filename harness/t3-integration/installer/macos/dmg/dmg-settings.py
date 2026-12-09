# dmgbuild settings for Rubato-Installer.dmg: a compact Finder window with the installer app
# alone in the middle at a large icon size, no toolbar or sidebar, and Rubato's icon on the volume.
# No background picture on purpose: Finder's file-name label turns white in dark mode and black in
# light mode, so any fixed picture leaves the label unreadable in one of them.
# Values come in with -D: app=<path to Install Rubato.app>, icon=<path to Rubato.icns>.
import os.path

app = defines["app"]  # noqa: F821 (dmgbuild injects `defines`)
app_name = os.path.basename(app)

format = "UDZO"
compression_level = 9
filesystem = "HFS+"
files = [app]
icon = defines["icon"]  # noqa: F821

show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
# Tall enough for the label even when the user keeps Finder's path and status bars on (global prefs).
window_rect = ((200, 200), (440, 360))
default_view = "icon-view"
show_icon_preview = False
arrange_by = None
icon_size = 128
text_size = 13
icon_locations = {app_name: (220, 120)}
