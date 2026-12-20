import { describe, expect, it } from "vite-plus/test";
import { machineId, machineLabel, machineOptions, routeMachine, visibleMachines } from "./rubatoMachines";

function server(environmentId: string, os: string, desktopHostScope = "", label = environmentId) {
  return {
    environmentId, label,
    connection: { phase: "connected" },
    entry: { target: { _tag: "BearerConnectionTarget", connectionId: environmentId } },
    serverConfig: { environment: { platform: { os }, desktopHostScope,
      capabilities: { windowsDrivePaths: os !== "darwin" },
      wslDistro: os === "linux" ? "Ubuntu" : "",
    } },
  };
}
const offline = <T extends ReturnType<typeof server>>(env: T) => ({ ...env, connection: { phase: "disconnected" } });
const mac = server("mac", "darwin");
const windows = server("windows", "windows", "desktop-a", "Office");
const linux = server("linux", "linux", "desktop-a", "Research");
const catalog = [linux, mac, windows];

describe("physical machines and execution endpoints", () => {
  it("groups remote siblings even after a rename, preserving exact project and history ids", () => {
    expect(visibleMachines(catalog)).toEqual([windows, mac]);
    expect(machineId(linux, catalog)).toBe(windows.environmentId);
    expect(machineLabel(linux, catalog)).toBe(windows.label);
    expect(machineOptions([linux], catalog)).toEqual([{ ...linux, label: windows.label }]);
    expect(visibleMachines(catalog, catalog, linux.environmentId)).toEqual([linux, mac]);
    expect(routeMachine(linux, catalog)).toBe(linux);
    expect(linux.label).toBe("Research");
  });
  it("uses the desktop-local registration even on older servers lacking remote scope", () => {
    const host = { ...server("local", "windows"), entry: { target: { _tag: "PrimaryConnectionTarget" } } };
    const secondary = { ...server("other", "linux"), entry: { target: { _tag: "BearerConnectionTarget", connectionId: "local:wsl:default" } } };
    const all = [host, secondary, server("other-machine", "linux")];
    expect(visibleMachines(all)).toEqual([host, all[2]]);
    expect(routeMachine(host, all, "/home/hello")).toBe(secondary);
    expect(routeMachine(secondary, all, "D:/hello")).toBe(host);
  });
  it("never combines namesakes, contradictory evidence, or multiple candidate hosts", () => {
    const unrelated = server("different", "linux", "desktop-b", windows.label);
    const legacy = server("legacy", "linux", "", "Office WSL (Ubuntu)");
    const other = { ...windows, environmentId: "other" };
    const all = [unrelated, legacy, windows, other, linux];
    expect(visibleMachines(all)).toEqual(all);
    expect(machineLabel(unrelated, all)).not.toBe(machineLabel(windows, all));
    expect(routeMachine(windows, all, "/home/project")).toBeUndefined();
  });
  it("routes absolute paths from either side, rejects unknown distros and never chooses another computer", () => {
    for (const start of [windows, linux]) {
      expect(routeMachine(start, catalog, "C:\\Users\\a")).toBe(windows);
      expect(routeMachine(start, catalog, "/mnt/c/project")).toBe(linux);
      expect(routeMachine(start, catalog, "\\\\wsl$\\ubuntu\\home\\p")).toBe(linux);
      expect(routeMachine(start, catalog, "//wsl.localhost/Fedora/home")).toBeUndefined();
      expect(routeMachine(start, catalog, "//wsl$/")).toBeUndefined();
      expect(routeMachine(start, catalog, "./child")).toBe(start);
    }
    expect(routeMachine(mac, catalog, "C:/project")).toBeUndefined();
    expect(routeMachine(mac, catalog, "/home/p")).toBe(mac);
    expect(routeMachine(linux, [windows, mac], "/home/p")).toBeUndefined();
  });
  it("never opens the wrong folder when one side is unavailable", () => {
    expect(routeMachine(windows, [windows, offline(linux), mac], "/home/project")).toBeUndefined();
    expect(routeMachine(linux, [offline(windows), linux, mac], "D:/project")).toBeUndefined();
    expect(routeMachine(linux, [windows, offline(linux)])).toBeUndefined();
    expect(visibleMachines([offline(windows), linux])).toEqual([linux]);
    expect(routeMachine(windows, [windows, linux, { ...linux, environmentId: "distro2" }], "/home/a")).toBeUndefined();
  });
});
