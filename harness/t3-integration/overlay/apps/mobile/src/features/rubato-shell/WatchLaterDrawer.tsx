import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useWatchLaterCopy } from "./watchLaterCopy";

export function WatchLaterDrawer(props: {
  readonly count: number;
  readonly disabled?: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly pane?: "screen" | "sidebar";
}) {
  const copy = useWatchLaterCopy();
  const sidebar = props.pane === "sidebar";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onToggle}
      className={cn(
        "min-h-[44px] flex-row items-center gap-2 active:opacity-60",
        sidebar ? "px-3" : "px-5",
      )}
    >
      <SymbolView
        name={props.expanded ? "chevron.down" : "chevron.right"}
        size={12}
        tintColorClassName={sidebar ? "accent-drawer-foreground-muted" : "accent-foreground-muted"}
      />
      <SymbolView name="bookmark" size={16} weight="regular" tintColorClassName="accent-primary" />
      <Text
        numberOfLines={1}
        className={cn(
          "min-w-0 flex-1 text-[15px] font-t3-semibold tabular-nums",
          sidebar ? "text-drawer-foreground" : "text-foreground",
        )}
      >
        {copy("Watch Later")} ({props.count})
      </Text>
    </Pressable>
  );
}
