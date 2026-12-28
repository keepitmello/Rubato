import { useRubatoPreview } from "../../hooks/useRubatoPreview";
import { Maximize2Icon, XIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { subscribeUiLanguage, uiLanguage, uiText } from "~/rubatoI18n";

/**
 * Matches ```html preview [title="..."]``` and ```html-preview [title="..."]```.
 * Plain ```html``` fences stay highlighted code.
 */
export function isRubatoHtmlPreviewFence(
  language: string | null | undefined,
  meta: string | null | undefined,
): boolean {
  const normalized = (language ?? "").trim().toLowerCase();
  if (normalized === "html-preview") return true;
  if (normalized !== "html") return false;
  return /\bpreview\b/i.test(meta ?? "");
}

function buildSandboxedDocument(source: string, channelId: string): string {
  const trimmed = source.trim();
  const resizeScript = `<script>
(function(){
  var id = ${JSON.stringify(channelId)};
  var previous = 0;
  function report(){
    var h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0
    );
    if (h > 0 && h !== previous && window.parent) {
      previous = h;
      window.parent.postMessage({ type: "rubato-html-height", id: id, height: h }, "*");
    }
  }
  window.addEventListener("load", report);
  if (typeof ResizeObserver !== "undefined" && document.documentElement) {
    new ResizeObserver(report).observe(document.documentElement);
  }
  setTimeout(report, 60);
})();
</script>`;

  if (/<\/body\s*>/i.test(trimmed)) {
    return trimmed.replace(/<\/body\s*>/i, `${resizeScript}</body>`);
  }
  if (/<html[\s>]/i.test(trimmed)) {
    return `${trimmed}${resizeScript}`;
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- HTML document wrapper, not UI copy
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  :root { color-scheme: light dark; }
  html, body {
    margin: 0;
    padding: 12px;
    font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif;
    box-sizing: border-box;
  }
</style>
</head>
<body>${trimmed}${resizeScript}</body>
</html>`;
}

export function RubatoHtmlPreview(props: {
  readonly code: string;
  readonly title: string | null;
  readonly isStreaming: boolean;
}) {
  const { code, title, isStreaming } = props;
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const channelId = useId();
  const inlineFrame = useRef<HTMLIFrameElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(320);

  const { anchor, near } = useRubatoPreview<HTMLElement>();
  const inline = near && !expanded && !isStreaming;
  const active = inline || expanded;
  const srcDoc = useMemo(() => active ? buildSandboxedDocument(code, channelId) : "", [active, code, channelId]);
  const measured = useRef(height);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to iframe postMessage height updates
  useEffect(() => {
    if (!inline) return;
    const onMessage = (event: MessageEvent) => {
      if (!event.source || event.source !== inlineFrame.current?.contentWindow) return;
      const data = event.data as { type?: unknown; id?: unknown; height?: unknown } | null;
      if (!data || data.type !== "rubato-html-height" || data.id !== channelId) return;
      if (typeof data.height === "number" && Number.isFinite(data.height) && data.height > 0) {
        const next = Math.max(180, Math.min(560, Math.ceil(data.height)));
        if (measured.current === next) return;
        measured.current = next;
        setHeight(next);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [channelId, inline]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the portal modal on global Escape key
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expanded]);

  const label = title?.trim() || uiText("HTML preview");
  const expandLabel = uiText("Expand");
  const closeLabel = uiText("Close");

  return (
    <>
      <figure ref={anchor}
        data-rubato-html-preview=""
        className="my-3 w-full"
      >
        <div className="group relative w-full overflow-hidden rounded-xl border border-border/70 bg-card text-card-foreground">
          {!isStreaming ? (
            <button
              type="button"
              data-html-preview-action="expand"
              aria-label={expandLabel}
              title={expandLabel}
              onClick={() => setExpanded(true)}
              className="absolute top-2 right-2 z-10 flex size-7 items-center justify-center rounded-md border border-border/60 bg-card/80 text-muted-foreground opacity-70 backdrop-blur-xs transition-opacity hover:opacity-100 hover:text-foreground group-hover:opacity-100"
            >
              <Maximize2Icon aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}

          {isStreaming ? (
            <div className="h-44 w-full animate-pulse bg-muted/40" aria-hidden />
          ) : !inline ? <div style={{ height }} aria-hidden /> : (
            <iframe
              ref={inlineFrame}
              srcDoc={srcDoc}
              title={label}
              // Never allow-same-origin: opaque origin isolates inline HTML from app session/storage.
              sandbox="allow-scripts allow-forms"
              loading="lazy"
              className="block w-full border-0"
              style={{ height, backgroundColor: "Canvas" }}
            />
          )}
        </div>
        {title?.trim() ? (
          <figcaption className="mt-1.5 text-xs text-muted-foreground">{title.trim()}</figcaption>
        ) : null}
      </figure>

      {expanded && typeof document !== "undefined"
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={label}
              data-rubato-html-preview-modal=""
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
              onClick={(event) => {
                if (event.target === event.currentTarget) setExpanded(false);
              }}
            >
              <div className="flex h-[85vh] w-[92vw] max-w-6xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
                <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-2.5 text-sm">
                  <span className="min-w-0 truncate font-semibold text-foreground">{label}</span>
                  <button
                    type="button"
                    data-html-preview-action="close"
                    aria-label={closeLabel}
                    onClick={() => setExpanded(false)}
                    className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <XIcon aria-hidden="true" className="size-4" />
                  </button>
                </div>
                <iframe
                  srcDoc={srcDoc}
                  title={label}
                  sandbox="allow-scripts allow-forms"
                  className="block size-full flex-1 border-0"
                  style={{ backgroundColor: "Canvas" }}
                />
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
