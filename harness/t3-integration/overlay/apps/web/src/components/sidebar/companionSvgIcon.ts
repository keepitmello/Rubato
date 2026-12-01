// A companion's SVG icon drawn inline, so its lines take the text colour (currentColor) like the rail
// icons beside it. The engine checked it before storing (harness/companion/line-icon sanitizeSvg); this
// checks again with the same lists before the markup reaches the DOM, and refuses rather than strips.
const ELEMENTS = new Set(["svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "title", "desc"]);
const ATTRIBUTES = new Set(["xmlns", "viewBox", "width", "height", "fill", "stroke", "stroke-width", "stroke-linecap",
  "stroke-linejoin", "stroke-miterlimit", "fill-rule", "clip-rule", "opacity", "fill-opacity", "stroke-opacity", "transform",
  "d", "cx", "cy", "r", "rx", "ry", "x", "y", "x1", "y1", "x2", "y2", "points"]);
export const SVG_ICON_LIMIT = 64 * 1024;

function decode(url: string): string | null {
  const base64 = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/.exec(url);
  if (!base64) return null;
  try { return new TextDecoder().decode(Uint8Array.from(atob(base64[1]!), (char) => char.charCodeAt(0))); }
  catch { return null; }
}

/** The checked markup of an SVG icon data URL, sized to its box; null for anything else. */
export function companionSvgMarkup(url: string): string | null {
  const text = decode(url);
  if (text === null || text.length > SVG_ICON_LIMIT) return null;
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const root = doc.documentElement;
  if (root.localName !== "svg" || doc.getElementsByTagName("parsererror").length > 0) return null;
  for (const element of [root, ...root.querySelectorAll("*")]) {
    if (!ELEMENTS.has(element.localName)) return null;
    for (const attribute of element.attributes) {
      if (!ATTRIBUTES.has(attribute.name) || /url\s*\(|javascript:|expression\s*\(/i.test(attribute.value)) return null;
    }
  }
  root.setAttribute("width", "100%");
  root.setAttribute("height", "100%");
  root.setAttribute("class", "size-full");
  root.setAttribute("aria-hidden", "true");
  return new XMLSerializer().serializeToString(root);
}

/** An SVG file chosen for an icon, as the data URL the engine takes; refused like the engine would. */
export async function svgIconDataUrl(file: File): Promise<string> {
  if (file.size > SVG_ICON_LIMIT) throw new Error("An SVG icon holds at most 64 KB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const url = `data:image/svg+xml;base64,${btoa(binary)}`;
  if (companionSvgMarkup(url) === null) throw new Error("This SVG uses something an icon may not (only shapes and colours).");
  return url;
}
