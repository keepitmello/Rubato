import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { rubatoOnboarding, type ImportItem, type ImportJob } from "../../state/rubatoOnboarding";
import {
  RubatoFilterBar,
  RubatoPageTabs,
  RubatoStatusTag,
} from "../settings/RubatoSettingsPatterns";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Spinner } from "../ui/spinner";

function category({ kind }: ImportItem) {
  return kind === "project" || kind === "skill" ? kind : "global";
}

export function RubatoImportPicker({
  environmentId,
  language,
}: {
  readonly environmentId: EnvironmentId;
  readonly language: "en" | "ko";
}) {
  const text = (en: string, ko: string) => (language === "ko" ? ko : en);
  const [items, setItems] = useState<ImportItem[]>([]);
  const [job, setJob] = useState<ImportJob | null>(null);
  const [tab, setTab] = useState("project");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [imported, setImported] = useState(new Set<string>());
  const [scan, setScan] = useState(0);
  const [waiting, setWaiting] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let closed = false;
    setWaiting(true);
    void rubatoOnboarding
      .scan(environmentId)
      .then((data) => {
        if (closed) return;
        setItems(data.items);
        setJob(data.job);
        setError(false);
        setSelected(
          (previous) =>
            new Set(
              data.items
                .filter((item) => !item.registered && previous.has(item.id))
                .map((item) => item.id),
            ),
        );
      })
      .catch(() => {
        if (!closed) setError(true);
      })
      .finally(() => {
        if (!closed) setWaiting(false);
      });
    return () => {
      closed = true;
    };
  }, [environmentId, scan]);

  useEffect(() => {
    if (!job?.running) return;
    let closed = false;
    let timer: number;
    async function check() {
      try {
        const next = await rubatoOnboarding.importProgress(environmentId);
        if (closed) return;
        setJob(next.job);
        setError(!next.job);
        if (!next.job?.running) return;
      } catch {
        if (!closed) setError(true);
      }
      if (!closed) timer = window.setTimeout(check, 1500);
    }
    timer = window.setTimeout(check, 1000);
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, [environmentId, job?.running]);

  useEffect(() => {
    if (!job || job.running) return;
    const done = job.results.filter((row) => row.status === "imported").map((row) => row.id);
    setImported((previous) => new Set([...previous, ...done]));
    const processed = new Set(
      job.results.filter((row) => row.status !== "failed").map((row) => row.id),
    );
    setSelected((previous) => new Set([...previous].filter((id) => !processed.has(id))));
  }, [job]);

  async function submit(ids: string[]) {
    setWaiting(true);
    setError(false);
    try {
      const response = await rubatoOnboarding.startImport(environmentId, ids, language);
      setJob(response.job);
    } catch {
      setError(true);
    } finally {
      setWaiting(false);
    }
  }

  const result = job && !job.running ? job : null;
  if (!items.some((item) => !item.registered && !item.unavailable) && !job && !error) {
    return (
      <p role="status" data-import-state={waiting ? "checking" : "empty"} translate="no" className="px-4 py-2 text-xs text-muted-foreground">
        {waiting ? text("Checking previous tools…", "이전에 쓰던 도구를 확인하는 중입니다…")
          : text("Nothing new to bring over.", "새로 가져올 항목이 없습니다.")}
      </p>
    );
  }
  const busy = waiting || Boolean(job?.running);
  const available = (item: ImportItem) =>
    !item.registered && !item.unavailable && !imported.has(item.id);
  const tabs = [
    { value: "project", label: text("Projects", "프로젝트") },
    { value: "skill", label: text("Skills", "스킬") },
    { value: "global", label: text("Settings & MCP", "전역 설정과 MCP") },
  ]
    .map((entry) => ({
      ...entry,
      count: items.filter((item) => category(item) === entry.value).length,
    }))
    .filter((entry) => entry.count);
  const active = tabs.some((entry) => entry.value === tab) ? tab : (tabs[0]?.value ?? "");
  const term = search.trim().toLowerCase();
  const shown = items.filter(
    (item) =>
      category(item) === active &&
      [item.name, item.summary, ...item.sources].some((field) =>
        field.toLowerCase().includes(term),
      ),
  );
  const choices = shown.filter(available);
  const picked = items.filter((item) => available(item) && selected.has(item.id));
  const all = choices.length > 0 && choices.every((item) => selected.has(item.id));
  function toggle(rows: ImportItem[], checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const item of rows) {
        if (checked) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
  }
  const title = text("Import from other tools", "다른 도구에서 가져오기");
  const reasons: Record<string, string> = {
    "open-desktop": text(
      "Open Rubato on this computer and check the folder.",
      "Rubato 앱을 열고 폴더를 확인하세요.",
    ),
    "optimization-failed": text(
      "Check your model connection or try fewer items.",
      "모델 연결을 확인하거나 항목을 나눠 시도하세요.",
    ),
    "unsupported-mcp": text("Unsupported MCP connection", "지원하지 않는 MCP 연결 방식"),
    "already-present": text("Already in Rubato", "이미 있는 항목"),
    "already-registered": text("Already registered", "이미 등록됨"),
    "apply-failed": text("Check write permissions.", "쓰기 권한을 확인하세요."),
  };
  return (
    <SettingsGroup translate="no" className="mt-2.5" divided={false}>
      <div>
        <div className="flex items-center justify-between gap-2 px-4 pt-3">
          <h2 className="text-[13px] font-semibold text-foreground">{title}</h2>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setScan((n) => n + 1)}>
            {text("Scan again", "다시 찾기")}
          </Button>
        </div>
        {error ? (
          <p role="alert" className="px-4 py-2 text-xs text-destructive">
            {text(
              "Couldn’t check the selection. Reconnect and scan again.",
              "선택 항목을 확인할 수 없습니다. 연결을 확인하고 다시 찾으세요.",
            )}
          </p>
        ) : null}
        {tabs.length ? (
          <>
            <p className="px-4 pt-0.5 pb-4 text-xs leading-relaxed text-muted-foreground">
              {text(
                "Register project folders without chat history. Your model adapts selected skills and settings for Rubato. Originals stay intact.",
                "프로젝트는 폴더만 등록합니다. 스킬과 설정은 연결한 모델이 Rubato에 맞게 다듬습니다. 원본은 그대로 남습니다.",
              )}
            </p>
            <RubatoPageTabs
              ariaLabel={title}
              items={tabs}
              value={active}
              className="px-4 [&_[role=tablist]]:overflow-y-hidden"
              onValueChange={(value) => {
                setTab(value);
                setSearch("");
              }}
            />
            <RubatoFilterBar
              ariaLabel={title}
              search={search}
              onSearchChange={setSearch}
              className="px-4 py-2"
              searchPlaceholder={text("Search by name or source", "이름이나 출처로 검색")}
              clearSearchLabel={text("Clear search", "검색어 지우기")}
              trailing={
                <Button
                  variant="ghost"
                  size="sm"
                  data-import-action="toggle-visible"
                  disabled={busy || !choices.length}
                  onClick={() => toggle(choices, !all)}
                >
                  {all
                    ? text("Clear selection", "선택 해제하기")
                    : term
                      ? text("Select matches", "검색 결과 선택하기")
                      : text("Select all", "전체 선택하기")}
                </Button>
              }
            />
            <div
              key={active}
              role="group"
              aria-label={title}
              className="max-h-72 overflow-y-auto overscroll-contain border-y border-border/50"
            >
              {shown.length === 0 ? (
                <p className="px-4 py-6 text-center text-xs text-muted-foreground">
                  {text("No matches", "검색 결과가 없습니다.")}
                </p>
              ) : null}
              {shown.map((item) => {
                const summary =
                  item.kind === "instruction"
                    ? text(
                        "Global instructions · " + item.summary,
                        "전역 지침 · " + item.summary.replace(/ lines?$/, "줄"),
                      )
                    : item.summary;
                const enabled = available(item);
                const checked = enabled && selected.has(item.id);
                return (
                  <label
                    key={item.id}
                    className={cn(
                      "flex min-h-[52px] items-center gap-3 px-4 py-2 not-first:border-t not-first:border-border/40",
                      enabled && !busy && "cursor-pointer hover:bg-muted/40",
                      checked && "bg-muted/50",
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={busy || !enabled}
                      onCheckedChange={(value) => toggle([item], value)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span
                          title={item.name}
                          className={cn(
                            "truncate text-[13px] font-medium",
                            !enabled && "text-muted-foreground",
                          )}
                        >
                          {item.name}
                        </span>
                        {item.sources.map((source) => (
                          <RubatoStatusTag key={source} tone="outline">
                            {source}
                          </RubatoStatusTag>
                        ))}
                        {item.unavailable ? (
                          <RubatoStatusTag tone="neutral">
                            {reasons[item.unavailable]}
                          </RubatoStatusTag>
                        ) : !enabled ? (
                          <RubatoStatusTag tone="success">
                            {item.registered
                              ? reasons["already-registered"]
                              : text("Imported", "가져옴")}
                          </RubatoStatusTag>
                        ) : item.conflict ? (
                          <span data-import-conflict="">
                            <RubatoStatusTag tone="warning">
                              {text("Overlap", "겹치는 항목")}
                            </RubatoStatusTag>
                          </span>
                        ) : null}
                        {item.recentAt ? (
                          <time
                            dateTime={item.recentAt}
                            className="ms-auto text-[11px] text-muted-foreground tabular-nums"
                          >
                            {text("Last used ", "최근 사용 ")}
                            {new Date(item.recentAt).toLocaleDateString(
                              language === "ko" ? "ko-KR" : "en-US",
                            )}
                          </time>
                        ) : null}
                      </span>
                      <span
                        title={summary}
                        className="mt-0.5 block truncate text-xs text-muted-foreground"
                      >
                        {summary}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </>
        ) : null}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
          aria-live="polite"
        >
          {job?.running ? (
            <span data-import-phase={job.phase} className="flex items-center gap-2 text-xs">
              <Spinner className="size-3.5" />
              {job.phase === "projects"
                ? text("Registering projects…", "프로젝트 등록 중…")
                : job.phase === "optimizing"
                  ? text("Adapting skills and settings…", "스킬과 설정을 다듬는 중입니다…")
                  : text("Saving…", "저장 중…")}{" "}
              {job.completed}/{job.total}
            </span>
          ) : items.length ? (
            <>
              <span data-import-selected-count={String(picked.length)} className="text-xs text-muted-foreground">
                {text(`${picked.length} selected`, `${picked.length}개 선택`)}
              </span>
              <div className="flex items-center gap-2">
                {picked.length ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-import-action="clear-all"
                    disabled={busy}
                    onClick={() => setSelected(new Set())}
                  >
                    {text("Clear all", "모두 해제하기")}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  data-import-action="submit"
                  disabled={busy || !picked.length}
                  onClick={() => void submit(picked.map((item) => item.id))}
                >
                  {text("Import selected", "선택한 항목 가져오기")}
                </Button>
              </div>
            </>
          ) : null}
          {result ? (
            <details
              className="w-full text-xs"
              open={result.failed > 0 || result.results.some((row) => row.summary)}
            >
              <summary className="cursor-pointer font-medium">
                {text(
                  `${result.imported} imported · ${result.skipped} skipped · ${result.failed} failed`,
                  `가져옴 ${result.imported}개 · 건너뜀 ${result.skipped}개 · 실패 ${result.failed}개`,
                )}
              </summary>
              <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                {result.results.map((row) => (
                  <li key={row.id} className="break-words">
                    {row.name} ·{" "}
                    {row.summary ||
                      reasons[row.reason ?? ""] ||
                      (row.status === "failed"
                        ? text(
                            "Couldn’t save safely",
                            "기존 설정을 보호하기 위해 저장할 수 없습니다.",
                          )
                        : row.status === "imported"
                          ? text("Imported", "가져옴")
                          : text("Kept existing settings", "기존 설정 유지"))}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      </div>
    </SettingsGroup>
  );
}
