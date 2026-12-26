// electron-builder afterPack: extra resources are in their final location, and signing,
// notarization, ZIP/blockmap generation and updater metadata generation all still follow.
const { lstat, lutimes, readdir } = require("node:fs/promises");
const path = require("node:path");

// A ZIP-compatible instant, independent of the build or release version.
const epoch = new Date("2000-01-01T00:00:00Z");

module.exports = async ({ appOutDir, packager }) => {
  const bundle = path.join(packager.getResourcesDir(appOutDir), "rubato");
  const entries = await readdir(bundle, { recursive: true, withFileTypes: true });
  // One shared iterator bounds filesystem concurrency. Dirent recursion doesn't follow links.
  const remaining = entries.values();
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (const entry of remaining) {
      const file = path.join(entry.parentPath, entry.name);
      if (!path.relative(bundle, file).split(path.sep).includes("node_modules")) continue;
      // Never change a source/cache inode shared with the staged app.
      if (entry.isFile() && (await lstat(file)).nlink > 1) continue;
      await lutimes(file, epoch, epoch);
    }
  }));
};
