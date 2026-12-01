/**
 * Children of the packaged app run its Electron binary with ELECTRON_RUN_AS_NODE. There, a
 * process.title change makes libuv check the process in to macOS LaunchServices as the app
 * bundle, so every task child, model catalog probe and dream run flashed a Rubato Dock icon.
 * Such children keep the binary's own name instead.
 */
export function isElectronNode(proc = process) {
  return Boolean(proc.versions?.electron)
}

const PACKAGE_NAME = "@earendil-works/pi-coding-agent"
const SETUP_PATH = "dist/cli/setup.js"
const TITLE_LINE = "    process.title = APP_NAME;\n"

/** Stock `cli.js` (model catalog probe, dream child) sets the title in setupCli. */
export function processTitlePatch(version) {
  return Object.freeze({
    id: "electron-process-title",
    packageName: PACKAGE_NAME,
    version,
    path: SETUP_PATH,
    preimageSha256: "4a2a7a0dbf82e2e5d18cec90896b36cbedce78b3d09e78d4040ac94fa3fbeba8",
    apply(source) {
      const index = source.indexOf(TITLE_LINE)
      if (index < 0 || source.indexOf(TITLE_LINE, index + TITLE_LINE.length) >= 0) {
        throw new Error("child-runtime process-title patch anchor mismatch")
      }
      return source.slice(0, index)
        + "    if (!process.versions.electron)\n        process.title = APP_NAME;\n"
        + source.slice(index + TITLE_LINE.length)
    },
  })
}
