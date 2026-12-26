import { useLocale } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { splitMobileToolLabelHierarchy } from "../../lib/rubatoToolPresentation";

/**
 * Renders a mobile tool row label with two-tone visual hierarchy: quiet verb, crisp primary
 * target (filename or query), and dimmed mono directory path when present.
 */
export function RubatoMobileToolLabel({
  text,
  tone = "default",
}: {
  readonly text: string;
  readonly tone?: "default" | "danger" | "warning";
}) {
  const locale = useLocale();
  if (tone !== "default") {
    return <>{text}</>;
  }
  const parts = splitMobileToolLabelHierarchy(text, locale);
  if (parts.verb === undefined && parts.secondary === undefined) {
    return <Text className="text-foreground/85">{parts.primary}</Text>;
  }
  return (
    <>
      {parts.verb ? <Text className="text-foreground-muted/75">{`${parts.verb} `}</Text> : null}
      <Text className="font-t3-medium text-foreground/90">{parts.primary}</Text>
      {parts.secondary ? (
        <Text className="font-mono text-2xs text-foreground-muted/60">{`  ${parts.secondary}`}</Text>
      ) : null}
    </>
  );
}
