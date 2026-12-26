import type { ProviderInstanceId } from "@t3tools/contracts";
import { reorderPickerIds } from "@t3tools/shared/rubatoAccountPrefs";
import { useState, type DragEvent, type HTMLAttributes } from "react";

export interface RubatoPickerDragItemProps {
  readonly className: string;
  readonly divProps: Pick<
    HTMLAttributes<HTMLDivElement>,
    "draggable" | "onDragStart" | "onDragOver" | "onDragLeave" | "onDrop" | "onDragEnd"
  >;
}

export function useRubatoPickerDrag(
  instanceEntries: ReadonlyArray<{ readonly instanceId: ProviderInstanceId }>,
  onReorderInstances?: (nextOrder: ReadonlyArray<string>) => void,
) {
  const [draggingInstanceId, setDraggingInstanceId] = useState<ProviderInstanceId | null>(null);
  const [dragOverInstanceId, setDragOverInstanceId] = useState<ProviderInstanceId | null>(null);
  const canReorder = onReorderInstances !== undefined && instanceEntries.length > 1;

  const forItem = (instanceId: ProviderInstanceId): RubatoPickerDragItemProps => {
    const isDragging = draggingInstanceId === instanceId;
    const isDragTarget =
      dragOverInstanceId === instanceId && draggingInstanceId !== null && draggingInstanceId !== instanceId;
    return {
      className: [
        "rounded-md transition-opacity",
        isDragging ? "opacity-40" : "",
        isDragTarget ? "ring-2 ring-primary/70" : "",
      ]
        .filter(Boolean)
        .join(" "),
      divProps: {
        draggable: canReorder,
        onDragStart: (event: DragEvent<HTMLDivElement>) => {
          if (!canReorder) return;
          setDraggingInstanceId(instanceId);
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", instanceId);
        },
        onDragOver: (event: DragEvent<HTMLDivElement>) => {
          if (!canReorder || draggingInstanceId === null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          if (dragOverInstanceId !== instanceId) setDragOverInstanceId(instanceId);
        },
        onDragLeave: () => {
          if (dragOverInstanceId === instanceId) setDragOverInstanceId(null);
        },
        onDrop: (event: DragEvent<HTMLDivElement>) => {
          if (!canReorder || draggingInstanceId === null) return;
          event.preventDefault();
          const fromId = draggingInstanceId;
          setDraggingInstanceId(null);
          setDragOverInstanceId(null);
          if (fromId === instanceId) return;
          const currentIds = instanceEntries.map((item) => item.instanceId);
          onReorderInstances?.(reorderPickerIds(currentIds, fromId, instanceId));
        },
        onDragEnd: () => {
          setDraggingInstanceId(null);
          setDragOverInstanceId(null);
        },
      },
    };
  };

  return { forItem };
}
