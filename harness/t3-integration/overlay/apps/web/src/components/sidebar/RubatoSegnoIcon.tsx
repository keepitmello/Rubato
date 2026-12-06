// Segno on the rail and in Settings: the tilted head with the fox ears, drawn on lucide's 24px grid
// so it sits among lucide icons (art: segno-rail-1-tilted-main.svg).
import { useMemo } from "react";

import { cn } from "../../lib/utils";
import { useCompanionIcon } from "../../state/rubatoCompanion";
import { companionSvgMarkup } from "./companionSvgIcon";

export function RubatoCompanionRailIcon({ companion, preview, className = "size-6" }: {
  companion: { id: string; title: string; nameless?: boolean };
  preview?: string;
  /** Its box; the rail's 24px unless a smaller place asks (the Working section's companions). */
  className?: string;
}) {
  const icon = useCompanionIcon(companion.id);
  const url = preview ?? icon;
  // An SVG icon (the line drawing from the companion's picture, line-icon) is drawn inline so its lines
  // take the text colour; a raster icon is a picture.
  const markup = useMemo(() => (url ? companionSvgMarkup(url) : null), [url]);
  if (markup) {
    return <span aria-hidden="true" data-rubato-companion-svg="" className={cn("shrink-0 [&>svg]:size-full", className)}
      dangerouslySetInnerHTML={{ __html: markup }} />;
  }
  if (url) return <img src={url} alt="" draggable={false} className={cn("shrink-0 object-contain", className)} />;
  if (companion.id === "segno") return <RubatoSegnoIcon className={cn("shrink-0", className)} />;
  return (
    <span aria-hidden="true" translate="no" className={cn("flex shrink-0 items-center justify-center rounded-full border border-border bg-muted font-medium text-xs", className)}>
      {companion.nameless ? "?" : Array.from(companion.title.trim())[0] ?? "?"}
    </span>
  );
}
// The inner ears carry Segno's violet; everything else follows the text color like the icons beside it.
const SEGNO_VIOLET = "#8b68a8";

const OUTLINE =
  "M13.17 12.14Q12.98 12.12 12.88 12.19Q12.79 12.26 12.74 12.48Q12.69 12.69 12.88 13.14Q13.07 13.60 14.24 15.79Q15.41 17.98 15.65 18.03Q15.89 18.08 15.96 17.98Q16.03 17.89 16.03 17.65Q16.03 17.41 15.79 16.65Q15.55 15.89 14.62 14.22Q13.69 12.55 13.53 12.36Q13.36 12.17 13.17 12.14Z M10.66 11.88Q10.59 11.69 10.35 11.71Q10.12 11.74 9.85 12.00Q9.59 12.26 9.35 12.64Q9.12 13.02 8.40 13.84Q7.68 14.65 7.04 15.79Q6.40 16.93 6.28 17.29Q6.16 17.65 6.21 17.84Q6.25 18.03 6.45 18.08Q6.64 18.13 6.75 18.03Q6.87 17.94 7.23 17.08Q7.59 16.22 8.04 15.55Q8.50 14.88 8.66 15.79Q8.83 16.70 8.97 16.98Q9.12 17.27 9.38 17.55Q9.64 17.84 9.88 17.96Q10.12 18.08 10.33 18.03Q10.55 17.98 10.62 17.84Q10.69 17.70 11.09 17.91Q11.50 18.13 11.69 18.03Q11.88 17.94 11.88 17.77Q11.88 17.60 11.62 17.44Q11.36 17.27 10.90 16.72Q10.45 16.17 10.31 16.22Q10.16 16.27 10.05 16.67Q9.93 17.08 9.71 16.74Q9.50 16.41 9.43 16.15Q9.35 15.89 9.33 15.48Q9.31 15.07 9.40 14.60Q9.50 14.12 9.78 13.50Q10.07 12.88 10.40 12.48Q10.74 12.07 10.66 11.88Z M14.31 10.38Q13.84 10.35 13.76 10.57Q13.69 10.78 14.34 11.19Q14.98 11.59 15.70 12.67Q16.41 13.74 16.70 14.60Q16.98 15.46 17.05 15.93Q17.13 16.41 17.08 17.10Q17.03 17.79 17.17 17.96Q17.32 18.13 17.48 18.10Q17.65 18.08 17.75 17.94Q17.84 17.79 17.86 17.08Q17.89 16.36 17.72 15.50Q17.55 14.65 17.13 13.67Q16.70 12.69 16.74 12.64Q16.79 12.60 18.27 12.93Q19.75 13.26 19.99 13.53Q20.23 13.79 20.87 13.88Q21.51 13.98 21.27 14.38Q21.04 14.79 20.65 15.17Q20.27 15.55 19.84 15.84Q19.41 16.12 19.15 16.22Q18.89 16.31 18.82 16.39Q18.75 16.46 18.72 16.67Q18.70 16.89 18.48 16.84Q18.27 16.79 18.20 16.86Q18.13 16.93 18.15 17.10Q18.17 17.27 18.37 17.39Q18.56 17.51 18.79 17.82Q19.03 18.13 19.25 18.10Q19.46 18.08 19.53 17.96Q19.61 17.84 19.53 17.39Q19.46 16.93 20.06 16.60Q20.65 16.27 21.20 15.72Q21.75 15.17 22.06 14.57Q22.37 13.98 22.39 13.81Q22.42 13.64 22.35 13.48Q22.28 13.31 21.61 13.19Q20.94 13.07 20.75 12.86Q20.56 12.64 19.58 12.48Q18.60 12.31 17.44 11.95Q16.27 11.59 15.96 11.26Q15.65 10.93 15.22 10.66Q14.79 10.40 14.31 10.38Z M13.26 6.90Q13.03 6.83 12.55 6.85Q12.07 6.87 11.45 7.04Q10.83 7.21 10.47 7.40Q10.12 7.59 9.93 7.78Q9.74 7.97 9.69 8.11Q9.64 8.26 9.69 8.45Q9.74 8.64 10.05 8.83Q10.35 9.02 11.50 9.11Q12.64 9.21 12.98 9.31Q13.31 9.40 13.36 9.47Q13.41 9.54 13.31 9.64Q13.22 9.73 12.74 9.95Q12.26 10.16 12.24 10.33Q12.21 10.50 12.31 10.57Q12.41 10.64 12.67 10.59Q12.93 10.55 13.29 10.35Q13.65 10.16 13.84 9.88Q14.03 9.59 13.98 9.38Q13.93 9.16 13.76 9.02Q13.60 8.88 13.34 8.78Q13.07 8.69 11.93 8.59Q10.78 8.49 10.52 8.38Q10.26 8.26 10.62 8.02Q10.97 7.78 11.62 7.61Q12.26 7.45 12.69 7.47Q13.12 7.49 13.07 7.59Q13.03 7.68 12.69 7.87Q12.36 8.07 12.33 8.16Q12.31 8.26 12.38 8.35Q12.45 8.45 12.86 8.33Q13.26 8.21 13.45 8.04Q13.65 7.87 13.72 7.61Q13.79 7.35 13.65 7.16Q13.50 6.97 13.26 6.90Z M11.28 9.90Q11.21 9.73 10.71 9.59Q10.21 9.45 9.76 9.47Q9.31 9.50 8.88 9.62Q8.45 9.73 7.30 9.09Q6.16 8.45 5.25 7.71Q4.35 6.97 4.18 6.90Q4.01 6.83 3.75 6.90Q3.49 6.97 3.25 7.45Q3.01 7.92 2.92 8.64Q2.82 9.35 2.63 9.50Q2.44 9.64 2.34 9.95Q2.25 10.26 2.27 10.90Q2.30 11.55 2.49 12.07Q2.68 12.60 2.61 12.71Q2.54 12.83 2.54 13.05Q2.54 13.26 2.89 14.00Q3.25 14.74 2.46 15.48Q1.68 16.22 1.70 16.51Q1.72 16.79 1.89 16.86Q2.06 16.93 2.63 16.91Q3.20 16.89 3.20 17.41Q3.20 17.94 3.30 18.03Q3.39 18.13 3.61 18.10Q3.82 18.08 3.89 17.96Q3.97 17.84 3.97 17.53Q3.97 17.22 4.11 16.70Q4.25 16.17 4.13 16.03Q4.01 15.89 3.51 16.03Q3.01 16.17 2.96 16.12Q2.92 16.08 3.44 15.58Q3.97 15.07 4.94 13.84Q5.92 12.60 6.45 12.09Q6.97 11.59 7.49 11.24Q8.02 10.88 8.83 10.57Q9.64 10.26 10.00 10.21Q10.35 10.16 10.74 10.21Q11.12 10.26 11.24 10.16Q11.36 10.07 11.28 9.90Z M3.89 8.30Q4.06 7.87 4.73 8.47Q5.40 9.07 6.42 9.69Q7.45 10.31 6.45 11.14Q5.44 11.98 4.68 12.95Q3.92 13.93 3.66 13.55Q3.39 13.17 3.51 13.02Q3.63 12.88 3.63 12.71Q3.63 12.55 3.42 12.02Q3.20 11.50 3.15 10.90Q3.11 10.31 3.35 10.21Q3.58 10.12 3.63 10.02Q3.68 9.93 3.70 9.33Q3.73 8.73 3.89 8.30Z";
const INNER_EARS =
  "M17.75 14.17Q17.70 14.22 17.77 14.41Q17.84 14.60 18.34 14.72Q18.84 14.84 18.60 14.98Q18.37 15.12 18.34 15.41Q18.32 15.69 18.37 15.74Q18.41 15.79 18.84 15.72Q19.27 15.65 19.30 15.46Q19.32 15.27 19.77 14.93Q20.23 14.60 20.20 14.43Q20.18 14.26 20.08 14.22Q19.99 14.17 18.89 14.15Q17.79 14.12 17.75 14.17Z M5.23 10.26Q4.63 9.59 4.47 9.64Q4.30 9.69 4.28 10.28Q4.25 10.88 4.06 10.97Q3.87 11.07 3.92 11.57Q3.97 12.07 4.11 12.31Q4.25 12.55 4.39 12.55Q4.54 12.55 4.59 12.48Q4.63 12.40 4.56 12.07Q4.49 11.74 4.70 11.67Q4.92 11.59 4.94 11.28Q4.97 10.97 5.21 11.14Q5.44 11.31 5.63 11.21Q5.83 11.12 5.83 11.02Q5.83 10.93 5.23 10.26Z";

export function RubatoSegnoIcon({ className, mono = false }: { className?: string; mono?: boolean }) {
  const ears = mono ? "currentColor" : SEGNO_VIOLET;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="0.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-rubato-segno-icon={mono ? "mono" : "main"}
      className={className}
    >
      <path fillRule="evenodd" d={OUTLINE} />
      <path fillRule="evenodd" fill={ears} stroke={ears} d={INNER_EARS} />
    </svg>
  );
}
