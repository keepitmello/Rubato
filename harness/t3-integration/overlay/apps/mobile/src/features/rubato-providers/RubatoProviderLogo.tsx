// Vendor brand mark for any Rubato provider ID or Antigravity, using T3's ProviderIcon
// and RubatoVendorMark (DESIGN.md: provider logos in their own colours).
import { ProviderIcon } from "../../components/ProviderIcon";
import { ANTIGRAVITY_ACP_NAV_ID, ANTIGRAVITY_DRIVER, RUBATO_DRIVER } from "./rubatoProvidersLogic";

export function RubatoProviderLogo(props: {
  readonly providerId: string;
  readonly size?: number;
}) {
  const size = props.size ?? 22;
  if (props.providerId === ANTIGRAVITY_ACP_NAV_ID || props.providerId === "google-antigravity") {
    return <ProviderIcon provider={ANTIGRAVITY_DRIVER} size={size} />;
  }
  if (props.providerId === "xai") {
    return <ProviderIcon provider="xai" size={size} />;
  }
  return <ProviderIcon provider={RUBATO_DRIVER} model={`${props.providerId}/_`} size={size} />;
}
