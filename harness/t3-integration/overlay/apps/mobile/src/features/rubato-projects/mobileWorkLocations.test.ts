import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { decodeDesktopLocations, mobileWorkTarget } from "./mobileWorkLocations";

const mac = { environmentId: EnvironmentId.make("mac"), id: ProjectId.make("lab"), archivedAt: null };
const oci = { environmentId: EnvironmentId.make("oci"), id: ProjectId.make("lab-cloud"), archivedAt: null };
const remote = { environmentId: oci.environmentId, projectId: oci.id };
const { values } = decodeDesktopLocations({ values: { rubatoWorkLocations: [{
  key: "lab", members: [{ environmentId: mac.environmentId, projectId: mac.id }, remote], preferred: remote,
}] } });
const byHost = new Map([[mac.environmentId, values.rubatoWorkLocations]]);
const projects = [mac, oci];
const online = [mac.environmentId, oci.environmentId];

it("uses the connected preferred checkout from the desktop client response", () => {
  expect(mobileWorkTarget(byHost, mac, projects, online)).toBe(oci);
});
it("leaves single-host projects on either machine to the standard picker", () => {
  for (const project of projects) {
    const single = { ...project, id: ProjectId.make("vaultone-asia") };
    expect(mobileWorkTarget(byHost, single, [...projects, single], online)).toBeUndefined();
  }
});
it("distinguishes a missing, archived or offline preference from no preference", () => {
  expect(mobileWorkTarget(byHost, mac, [mac], online)).toBeNull();
  expect(mobileWorkTarget(byHost, mac, projects, [mac.environmentId])).toBeNull();
  expect(mobileWorkTarget(byHost, mac, [{ ...oci, archivedAt: new Date().toISOString() }, mac], online)).toBeNull();
});
