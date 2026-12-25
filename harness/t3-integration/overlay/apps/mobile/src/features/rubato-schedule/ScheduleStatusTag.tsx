import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { StatusTone } from "./scheduleTypes";

const TONE_CONTAINER: Record<StatusTone, string> = {
  info: "bg-adaptive-sky-500-a12-a16",
  success: "bg-adaptive-emerald-500-a12-a16",
  danger: "bg-danger",
  warning: "bg-warning",
  neutral: "bg-subtle",
};

const TONE_TEXT: Record<StatusTone, string> = {
  info: "text-adaptive-sky-700-300",
  success: "text-adaptive-emerald-700-300",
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
