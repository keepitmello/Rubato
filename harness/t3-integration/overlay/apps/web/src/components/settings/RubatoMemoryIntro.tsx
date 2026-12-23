import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { rubatoMemory } from "../../state/rubatoMemory";
import { Button } from "../ui/button";
import {
  Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle,
} from "../ui/dialog";
import { DreamLink } from "./RubatoDreamLink";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { RubatoSkillProposalNotice } from "./RubatoSkillProposals";

const SEEN_KEY = "rubato.memory.intro.seen";

export function RubatoMemoryIntro() {
  const environmentId = useReadyEnvironmentId();
  const pathname = useLocation({ select: (location) => location.pathname });
  const [seen, setSeen] = useState(() => window.localStorage.getItem(SEEN_KEY) === "1");
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (seen || environmentId === null) return;
    let cancelled = false;
    rubatoMemory.status(environmentId).then(
      () => { if (!cancelled) setAvailable(true); },
      // No memory route on this connection (an older server, a remote browser): nothing to introduce.
      () => {},
    );
    return () => { cancelled = true; };
  }, [seen, environmentId]);

  const close = () => {
    window.localStorage.setItem(SEEN_KEY, "1");
    setSeen(true);
  };
  // The first-run wizard owns the screen until it is done.
  if (pathname.startsWith("/welcome")) return null;
  if (seen || !available) return <RubatoSkillProposalNotice />;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogPopup showCloseButton={false} bottomStickOnMobile={false} className="w-full max-w-lg">
        <DialogHeader>
          <DialogTitle>Rubato remembers your projects</DialogTitle>
          <DialogDescription>
            Rubato organizes new conversations daily. Open Memory to review what each project and companion remembers.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DreamLink onOpen={close} />
          <Button onClick={close}>Done</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
