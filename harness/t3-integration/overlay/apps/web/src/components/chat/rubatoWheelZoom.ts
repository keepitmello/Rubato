/** Keep T3's focal-point adjustment and synchronous layout, but only once per paint. */
export function wheelZoom(zoom: number, max: number, apply: (zoom: number, point: { x: number; y: number }) => void) {
  let frame: number | undefined;
  let target = zoom;
  let point: { x: number; y: number };
  return {
    push(delta: number, focus: typeof point) {
      target = Math.min(max, Math.max(1, target * Math.exp(-delta * 0.01)));
      point = focus;
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        apply(target, point);
      });
    },
    cancel() { if (frame !== undefined) cancelAnimationFrame(frame); },
  };
}
