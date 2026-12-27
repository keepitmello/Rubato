import { useId } from "react";

export type DeviceKind = "laptop" | "desktop" | "server" | "phone";

/** Theme-lit hardware. Each screen and clip owns its ID, including in portalled dialogs. */
export function RubatoDeviceArt({ kind }: { kind: DeviceKind }) {
  const id = useId();
  const metal = `url(#${id}-metal)`;
  const sky = `url(#${id}-sky)`;
  const wave = `url(#${id}-wave)`;
  const edge = "var(--muted-foreground)";
  const ink = "var(--foreground)";
  const light = "color-mix(in oklab, var(--info) 26%, var(--background))";
  const screen = (x: number, y: number, width: number, height: number, radius: number) => (
    <>
      <clipPath id={`${id}-screen`}><rect x={x} y={y} width={width} height={height} rx={radius} /></clipPath>
      <g clipPath={`url(#${id}-screen)`}>
        <rect x={x} y={y} width={width} height={height} fill={sky} />
        <g transform={`translate(${x} ${y}) scale(${width / 120} ${height / 80})`}>
          <path d="M-5 74 Q25 78 61 29T140 0V89H-5" fill={wave} />
          <path d="M-5 86Q67 79 87 38T137 16V88" fill={sky} />
          <path d="M-5 93 Q78 84 116 32L141 40V90" fill={wave} />
        </g>
      </g>
    </>
  );
  return (
    <svg viewBox={kind === "phone" ? "42 0 56 92" : "0 0 140 92"} aria-hidden className="rb-device-art">
      <defs>
        <linearGradient id={`${id}-metal`} x2="0" y2="1">
          <stop stopColor="var(--background)" /><stop offset=".4" stopColor={light} /><stop offset="1" stopColor={edge} />
        </linearGradient>
        <linearGradient id={`${id}-sky`} x2="1" y2="1">
          <stop stopColor={light} /><stop offset=".52" stopColor="var(--primary)" /><stop offset="1" stopColor={ink} />
        </linearGradient>
        <linearGradient id={`${id}-wave`} x2="0" y2="1">
          <stop stopColor={light} /><stop offset=".45" stopColor="var(--info)" /><stop offset="1" stopColor={ink} />
        </linearGradient>
      </defs>
      {kind === "laptop" ? <>
        <rect x="12" y="5" width="116" height="77" rx="6" fill={ink} stroke={edge} />
        {screen(16, 9, 108, 69, 3)}
        <rect x="61" y="8" width="18" height="4" rx="2" fill={ink} />
        <path d="M1 81h138q0 6-11 6H12Q1 87 1 81" fill={metal} />
        <rect x="58" y="81" width="24" height="2" rx="1" fill={edge} />
      </> : kind === "server" ? [0, 1, 2].map(j => (
        <g key={j} transform={`translate(0 ${j * 24})`}>
          <path d="M19 17l11-10q2-2 6-2h68q4 0 6 2l11 10" fill={metal} />
          <rect x="18" y="16" width="104" height="21" rx="5" fill={metal} stroke={edge} />
          <rect x="24" y="20" width="92" height="12" rx="3" fill={ink} />
          <path d="M30 26h56" stroke={edge} strokeWidth="6" strokeDasharray="1.6 2.4" />
          <circle cx="102" cy="26" r="2" fill={light} /><circle cx="109" cy="26" r="2" fill="var(--primary)" />
        </g>
      )) : kind === "desktop" ? <>
        <rect x="61" y="65" width="18" height="19" fill={edge} />
        <rect x="45" y="83" width="50" height="4" rx="2" fill={metal} />
        <rect x="5" y="5" width="130" height="68" rx="4" fill={ink} stroke={edge} />
        {screen(9, 9, 122, 59, 1)}
      </> : <>
        <rect x="49" y="1" width="42" height="89" rx="9" fill={ink} stroke={edge} />
        {screen(52, 4, 36, 83, 7)}
        <rect x="63" y="6" width="14" height="4" rx="2" fill={ink} />
        <rect x="63" y="83" width="14" height="1" fill="var(--background)" />
      </>}
    </svg>
  );
}
