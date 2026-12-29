import { linkedLocations, locationRef, sameLocation } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useLocale } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { workLocationsAtom } from "./mobileWorkLocations";

// Never move an already-stamped draft (including uploads) on reconnect.
export function useConfirmWorkLocation() {
  const ko = useLocale().startsWith("ko");
  return (project: EnvironmentProject, label: string) => {
    const ref = locationRef(project);
    const link = linkedLocations(appAtomRegistry.get(workLocationsAtom).get(project.environmentId), ref);
    if (!link || sameLocation(link.preferred, ref)) return true;
    return new Promise<boolean>((resolve) => {
      void Dialog.confirm({
        title: ko ? `${label}에서 시작할까요?` : `Start on ${label}?`,
        message: ko ? "이 프로젝트의 기본 환경과 다릅니다." : "This isn’t the project’s preferred environment.",
        confirmText: ko ? "시작하기" : "Start",
        onConfirm: () => resolve(true), onCancel: () => resolve(false),
      });
    });
  };
}
