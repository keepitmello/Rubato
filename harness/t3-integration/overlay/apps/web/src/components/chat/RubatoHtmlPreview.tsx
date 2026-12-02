import { useGT } from "gt-react";
import { Code2Icon, EyeIcon, Globe2Icon, Maximize2Icon, XIcon } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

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
  function report(){
    var h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0
    );
    if (h > 0 && window.parent) {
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
  readonly children?: ReactNode;
}) {
  const { code, title, isStreaming, children } = props;
  const gt = useGT();
  const channelId = useId();
  const [showCode, setShowCode] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(320);

  const srcDoc = isStreaming ? "" : buildSandboxedDocument(code, channelId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to iframe postMessage height updates
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; id?: unknown; height?: unknown } | null;
      if (!data || data.type !== "rubato-html-height" || data.id !== channelId) return;
      if (typeof data.height === "number" && Number.isFinite(data.height) && data.height > 0) {
        setHeight(Math.max(180, Math.min(560, Math.ceil(data.height) + 4)));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [channelId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the portal modal on global Escape key
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expanded]);

  const label = title?.trim() || gt("HTML 미리보기");
  const toggleLabel = showCode ? gt("미리보기") : gt("코드 보기");
  const expandLabel = gt("크게 보기");
  const closeLabel = gt("닫기");

  return (
    <>
      <div
        data-rubato-html-preview=""
        className="my-3 flex w-full flex-col overflow-hidden rounded-xl border border-border/90 bg-card text-card-foreground shadow-xs"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-muted/45 px-3 py-1.5 text-xs">
          <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            <Globe2Icon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
            <span className="truncate">{label}</span>
          </span>
          {!isStreaming ? (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setShowCode((v) => !v)}
                className="flex items-center gap-1 rounded-md px-2 py-0.5 font-medium text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {showCode ? (
                  <EyeIcon aria-hidden="true" className="size-3" />
                ) : (
                  <Code2Icon aria-hidden="true" className="size-3" />
                )}
                <span>{toggleLabel}</span>
              </button>
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="flex items-center gap-1 rounded-md bg-primary/12 px-2 py-0.5 font-medium text-xs text-primary transition-colors hover:bg-primary/20"
              >
                <span>{expandLabel}</span>
                <Maximize2Icon aria-hidden="true" className="size-3" />
              </button>
            </div>
          ) : null}
        </div>

        {isStreaming ? (
          <div className="h-44 w-full animate-pulse bg-muted/40" aria-hidden />
        ) : showCode ? (
          <div className="max-h-[28rem] overflow-auto p-3 text-xs">{children}</div>
        ) : (
          <iframe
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
                  <span className="flex min-w-0 items-center gap-2 font-semibold text-foreground">
                    <Globe2Icon aria-hidden="true" className="size-4 shrink-0 text-primary" />
                    <span className="truncate">{label}</span>
                  </span>
                  <button
                    type="button"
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
