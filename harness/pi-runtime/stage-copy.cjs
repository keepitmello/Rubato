const { cpSync } = require("node:fs");

const [source, output] = process.argv.slice(2);
cpSync(source, output, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
