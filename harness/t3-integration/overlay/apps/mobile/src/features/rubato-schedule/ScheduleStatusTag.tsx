import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { StatusTone } from "./scheduleTypes";

const TONE_CONTAINER: Record<StatusTone, string> = {
  info: "bg-subtle",
  success: "bg-subtle",
  danger: "bg-danger",
  warning: "bg-warning",
  neutral: "bg-subtle",
};

const TONE_TEXT: Record<StatusTone, string> = {
  info: "text-primary-text",
  success: "text-foreground-muted",
  danger: "text-danger-foreground",
  warning: "text-warning-foreground",
  neutral: "text-foreground-muted",
};

export function ScheduleStatusTag(props: {
  readonly label: string;
  readonly tone: StatusTone;
}) {
  return (
    <View className={cn("self-start rounded-md px-2 py-0.5", TONE_CONTAINER[props.tone])}>
      <Text textRole="caption" className={cn("font-t3-medium", TONE_TEXT[props.tone])}>
        {props.label}
      </Text>
    </View>
  );
}
