// Editorial alert roles for rubatoThemes.ts. Keep the blue, green, purple, amber,
// red and cyan distinct even when a theme shares one hue for accent and update.
// These are the sRGB results of fitting chroma at fixed OKLCH hue, then adjusting
// lightness for 4.56:1 labels and 3.04:1 marks against canvas, muted and raised
// surfaces. The second pair is fitted separately against messageSurface.
export type RubatoAlertKind = "note" | "tip" | "important" | "warning" | "caution" | "insight";

type AlertRoles = Readonly<Record<RubatoAlertKind, readonly [
  ink: string, mark: string, userInk: string, userMark: string,
]>>;

const light: AlertRoles = {
  note: ["#0165cf", "#0278f2", "#025fc3", "#0278f2"],
  tip: ["#017846", "#019659", "#017142", "#019156"],
  important: ["#853ae1", "#9751f7", "#8134dc", "#9751f7"],
  warning: ["#ac4c01", "#d76102", "#a14701", "#cd5d02"],
  caution: ["#c90138", "#e90643", "#c60037", "#e90643"],
  insight: ["#047380", "#048f9f", "#046c79", "#038b9b"],
};

const dark: AlertRoles = {
  note: ["#8cbaff", "#78adfe", "#8cbaff", "#78adfe"],
  tip: ["#6cd59d", "#62cb94", "#6cd59d", "#62cb94"],
  important: ["#c9a9ff", "#be96ff", "#c9a9ff", "#be96ff"],
  warning: ["#ffc27d", "#ffb457", "#ffc27d", "#ffb457"],
  caution: ["#ff9f9e", "#ff8082", "#ff9f9e", "#ff8082"],
  insight: ["#5fcee1", "#52c2d5", "#5fcee1", "#52c2d5"],
};

const lightVariants: Readonly<Record<string, AlertRoles>> = {
  ocean: {
    ...light,
    note: ["#0068d4", "#0278f2", "#015ec1", "#0278f2"],
    tip: ["#017947", "#019659", "#036f41", "#048f55"],
    important: ["#853ae1", "#9751f7", "#7f32da", "#9751f7"],
    warning: ["#ad4d02", "#dd6403", "#9f4600", "#cb5b00"],
    caution: ["#c90138", "#e90643", "#c30237", "#e90643"],
    insight: ["#047380", "#048f9f", "#016b77", "#038999"],
  },
  ink: {
    ...light,
    tip: ["#017846", "#019659", "#017142", "#019056"],
    important: ["#853ae1", "#9751f7", "#8033db", "#9751f7"],
    caution: ["#c90138", "#e90643", "#c50137", "#e90643"],
  },
  manuscript: {
    ...light,
    tip: ["#017846", "#019659", "#017142", "#019056"],
    important: ["#853ae1", "#9751f7", "#8033db", "#9751f7"],
    caution: ["#c90138", "#e90643", "#c50137", "#e90643"],
  },
  studio: {
    ...light,
    note: ["#0165cf", "#0278f2", "#0160c4", "#0278f2"],
    warning: ["#ac4c01", "#d76102", "#a24802", "#cd5d02"],
    insight: ["#047380", "#048f9f", "#016d7a", "#038b9b"],
  },
  dusk: {
    ...light,
    tip: ["#017846", "#019659", "#017142", "#019056"],
    important: ["#853ae1", "#9751f7", "#8033db", "#9751f7"],
    warning: ["#ab4c02", "#d76102", "#a14701", "#cd5d02"],
    caution: ["#c90138", "#e90643", "#c50137", "#e90643"],
    insight: ["#047380", "#048f9f", "#046c79", "#018b9a"],
  },
  moss: {
    ...light,
    note: ["#0066d0", "#0278f2", "#0160c4", "#0278f2"],
    warning: ["#ac4c01", "#d96202", "#a24802", "#cd5d02"],
    insight: ["#047380", "#048f9f", "#016d7a", "#038b9b"],
  },
  garnet: {
    ...light,
    tip: ["#017846", "#019659", "#017041", "#019056"],
    important: ["#853ae1", "#9751f7", "#8033db", "#9751f7"],
    warning: ["#ab4c02", "#d76102", "#a14701", "#cd5c00"],
    caution: ["#c90138", "#e90643", "#c40137", "#e90643"],
    insight: ["#047380", "#048f9f", "#046c79", "#058a99"],
  },
};

export function rubatoAlertPalette(id: string, appearance: "light" | "dark"): AlertRoles {
  if (appearance === "dark") return dark;
  return lightVariants[id === "ocean-reverse" ? "ocean" : id] ?? light;
}
