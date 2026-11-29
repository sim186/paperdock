// The console: what PaperDock says to the devices and what they answer,
// live. Lines are collected by the Rust side (src-tauri/src/console.rs);
// this panel loads the backlog when it opens and follows new lines.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, LogEntry } from "../api";
import { IconButton, Segmented, Switch } from "../components";
import { useI18n } from "../i18n";
import { useSnackbar } from "../snackbar";
import { storageGet, storageSet } from "../storage";

const MAX = 500;

export type ConsoleFilter = "all" | "print" | "scan" | "device";

const GROUPS: Record<Exclude<ConsoleFilter, "all">, string[]> = {
  print: ["ipp", "print"],
  scan: ["escl", "wsscan", "scan"],
  device: ["ledm", "probe", "discovery", "http"],
};

export function matches(e: LogEntry, filter: ConsoleFilter, problemsOnly: boolean) {
  if (problemsOnly && e.level === "info") return false;
  return filter === "all" || GROUPS[filter].includes(e.source);
}

/** Backlog and live lines together: by id, without duplicates, the newest MAX. */
export function mergeEntries(a: LogEntry[], b: LogEntry[]): LogEntry[] {
  const byId = new Map<number, LogEntry>();
  for (const e of a) byId.set(e.id, e);
  for (const e of b) byId.set(e.id, e);
  return [...byId.values()].sort((x, y) => x.id - y.id).slice(-MAX);
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
export function clock(ms: number) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** Plain text for a bug report. */
export function asText(list: LogEntry[]) {
  return list.map((e) => `${clock(e.time)} ${e.level.toUpperCase().padEnd(5)} [${e.source}] ${e.message}`).join("\n");
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Older webviews: the selection route still works.
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}

const HEIGHT_MIN = 140;

export default function ConsolePanel({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const snack = useSnackbar();
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [filter, setFilterState] = useState<ConsoleFilter>(
    () => (storageGet("consoleFilter") as ConsoleFilter | null) ?? "all",
  );
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [height, setHeight] = useState(() => Number(storageGet("consoleHeight")) || 280);
  const listRef = useRef<HTMLDivElement>(null);
  // Follow new lines unless the user scrolled up to read.
  const stick = useRef(true);

  const setFilter = (f: ConsoleFilter) => {
    setFilterState(f);
    storageSet("consoleFilter", f);
  };

  useEffect(() => {
    let live = true;
    let un: (() => void) | undefined;
    listen<LogEntry>("console-entry", (e) => setEntries((prev) => mergeEntries(prev, [e.payload]))).then((u) => {
      if (live) un = u;
      else u();
    });
    api
      .consoleEntries()
      .then((list) => live && setEntries((prev) => mergeEntries(list, prev)))
      .catch(() => {});
    return () => {
      live = false;
      un?.();
    };
  }, []);

  const shown = useMemo(() => entries.filter((e) => matches(e, filter, problemsOnly)), [entries, filter, problemsOnly]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [shown]);

  const onScroll = () => {
    const el = listRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  // Drag the top edge to resize.
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = height;
    const max = Math.round(window.innerHeight * 0.8);
    let h = h0;
    const move = (ev: PointerEvent) => {
      h = Math.min(max, Math.max(HEIGHT_MIN, h0 + y0 - ev.clientY));
      setHeight(h);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      storageSet("consoleHeight", String(h));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const copy = async () => {
    await copyText(asText(shown));
    snack(t("console.copied", { n: shown.length }), { kind: "success" });
  };

  const clear = async () => {
    await api.consoleClear().catch(() => {});
    setEntries([]);
  };

  return (
    <section className="console" style={{ height }} aria-label={t("console.title")}>
      <div
        className="console-grip"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("console.resize")}
        onPointerDown={startResize}
      />
      <header className="console-head">
        <h2 className="title-s">{t("console.title")}</h2>
        <Segmented<ConsoleFilter>
          label={t("console.filter")}
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: t("console.all") },
            { value: "print", label: t("console.print") },
            { value: "scan", label: t("console.scan") },
            { value: "device", label: t("console.device") },
          ]}
        />
        <div className="console-problems">
          <Switch label={t("console.problemsOnly")} checked={problemsOnly} onChange={setProblemsOnly} />
        </div>
        <span className="grow" />
        <IconButton icon="content_copy" label={t("console.copy")} onClick={copy} disabled={!shown.length} />
        <IconButton icon="delete_sweep" label={t("console.clear")} onClick={clear} disabled={!entries.length} />
        <IconButton icon="close" label={t("common.close")} onClick={onClose} />
      </header>
      <div className="console-list" ref={listRef} onScroll={onScroll} role="log" aria-live="polite">
        {shown.length === 0 ? (
          <p className="console-empty body-s muted">{entries.length ? t("console.noMatch") : t("console.empty")}</p>
        ) : (
          shown.map((e) => (
            <div key={e.id} className={`console-row ${e.level}`}>
              <span className="console-time">{clock(e.time)}</span>
              <span className="console-src">{e.source}</span>
              <span className="console-msg">{e.message}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
