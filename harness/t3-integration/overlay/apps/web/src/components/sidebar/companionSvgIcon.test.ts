// @vitest-environment jsdom
import { expect, it } from "vite-plus/test";

import { companionSvgMarkup } from "./companionSvgIcon";

const url = (svg: string) => `data:image/svg+xml;base64,${btoa(svg)}`;
const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor"><path fill-rule="evenodd" d="M1 1L23 23" /><path fill="#be896a" d="M2 2L4 4" /></svg>';

it("draws a line icon's shapes and colours inline, sized to its box", () => {
  const markup = companionSvgMarkup(url(icon))!;
  expect(markup).toContain('d="M1 1L23 23"');
  expect(markup).toContain('fill="#be896a"');
  expect(markup).toContain('width="100%"');
  expect(markup).toContain('class="size-full"');
});

it.each([
  ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>alert(1)</script></svg>', "script"],
  ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="alert(1)"><path d="M0 0" /></svg>', "handler"],
  ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="url(#a)" d="M0 0" /></svg>', "url()"],
  ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><foreignObject /></svg>', "foreignObject"],
  ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><image href="https://x/y.png" /></svg>', "image"],
  ["<svg", "broken"],
])("refuses an SVG with %s (%s)", (svg) => {
  expect(companionSvgMarkup(url(svg))).toBeNull();
});

it("leaves a raster icon to the img path", () => {
  expect(companionSvgMarkup("data:image/png;base64,AAAA")).toBeNull();
});
