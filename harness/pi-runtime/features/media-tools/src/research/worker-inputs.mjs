import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export const MAX_INPUT_BYTES = 8 * 1024 * 1024;
export const MAX_INPUT_FILES = 32;

function transform(worker, params, convert) {
	if (!params || typeof params !== "object" || Array.isArray(params) || params[worker.required] === undefined || !Object.hasOwn(params, worker.required)) {
		throw new Error(`Expected ${worker.required}.`);
	}
	const result = {};
	let count = 0;
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined) continue;
		if (worker.localOnly && Object.hasOwn(worker.localOnly, key)) throw new Error(worker.localOnly[key]);
		if (worker.files && Object.hasOwn(worker.files, key)) {
			const many = worker.files[key] === "many";
			const list = many ? value : [value];
			if (!Array.isArray(list) || (count += list.length) > MAX_INPUT_FILES) throw new Error("Too many worker files.");
			result[key] = many ? list.map(convert) : convert(value);
		} else {
			if (!Object.hasOwn(worker.fields, key) || !worker.fields[key](value)) throw new Error(`Invalid worker argument: ${key}`);
			result[key] = value;
		}
	}
	return result;
}

export function bundleInputs(worker, params, cwd) {
	let remaining = MAX_INPUT_BYTES;
	return transform(worker, params, source => {
		if (typeof source !== "string" || source.split(/[\\/]/).includes("..")) throw new Error("Invalid worker file path.");
		const name = basename(source).replace(/[^\w.-]/g, "_").slice(-120);
		const fd = openSync(resolve(cwd, source), constants.O_RDONLY | constants.O_NONBLOCK);
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile() || stat.size > remaining) throw new Error("Expected regular files totaling at most 8 MiB.");
			remaining -= stat.size;
			const data = Buffer.alloc(stat.size);
			if (readSync(fd, data) !== data.length) throw new Error("Could not read worker file.");
			return { name, data: data.toString("base64") };
		} finally { closeSync(fd); }
	});
}

// The host chooses every directory. Never interpret wire values as local paths.
export async function withWorkerInputs(worker, params, dir, prepare) {
	const scratch = join(dir, "inputs");
	let remaining = MAX_INPUT_BYTES;
	let count = 0;
	try {
		return await prepare(transform(worker, params, file => {
			if (!file || typeof file.name !== "string" || !/^[\w.-]{1,120}$/.test(file.name) || /^\.+$/.test(file.name)
				|| typeof file.data !== "string" || file.data.length > 4 * Math.ceil(remaining / 3)) throw new Error("Invalid worker attachment.");
			const data = Buffer.from(file.data, "base64");
			if (data.length > remaining || data.toString("base64") !== file.data) throw new Error("Invalid worker attachment.");
			remaining -= data.length;
			if (!count) mkdirSync(scratch, { mode: 0o700 });
			const path = join(scratch, `${++count}-${file.name}`);
			writeFileSync(path, data, { flag: "wx", mode: 0o600 });
			return path;
		}));
	} finally {
		if (count) rmSync(scratch, { recursive: true, force: true });
	}
}
