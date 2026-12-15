// Pure driver boundary. Never return raw diagnostic messages, paths or permission rows.
export const macDriver = "/Applications/CuaDriver.app/Contents/MacOS/cua-driver";
export function driverHealth(report, doctor) {
	const checks = new Map((Array.isArray(report?.checks) ? report.checks : []).map(c => [c?.name, c?.status]));
	const fails = key => checks.get(key) === "fail";
	const duplicate = Array.isArray(doctor?.probes) && doctor.probes.some(p => p?.label === "duplicate copies" &&
		["warning", "warn", "error", "fail"].includes(p.status));
	return {
		version: typeof report?.driver_version === "string" ? report.driver_version : null,
		incompatible: fails("platform_supported") || fails("binary_version"),
		inactive: fails("session_active") || fails("windowserver_connection"),
		accessibilityDenied: fails("tcc_accessibility") || fails("ax_capability"),
		screenDenied: fails("tcc_screen_recording"),
		captureVerified: checks.get("screen_capture_capability") === "pass",
		bundleMismatch: fails("bundle_identity"), duplicate,
	};
}
