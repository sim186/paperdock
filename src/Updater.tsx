// New versions: at startup (at most once a day) ask the GitHub release
// (latest.json, see tauri.conf.json) whether there is a newer PaperDock, and
// offer to install it. The package is signed; the plugin checks it against
// the public key built into the app before installing.
import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "./api";
import { Button, Dialog, LinearProgress } from "./components";
import { useI18n } from "./i18n";
import { storageGet, storageSet } from "./storage";

const DAY_MS = 24 * 60 * 60 * 1000;
const RELEASES = "https://github.com/sim186/paperdock/releases/latest";

/** Whether to ask GitHub now: not in development, not more than once a day. */
export function shouldCheck(now: number, lastCheck: string | null, dev: boolean) {
  if (dev) return false;
  const last = Number(lastCheck) || 0;
  return now - last >= DAY_MS || now < last;
}

type Phase = "offer" | "downloading" | "installing" | "busy" | "error";

export default function UpdatePrompt() {
  const { t } = useI18n();
  const [update, setUpdate] = useState<Update | null>(null);
  const [phase, setPhase] = useState<Phase>("offer");
  const [pct, setPct] = useState<number | null>(null);
  const [detail, setDetail] = useState("");

  useEffect(() => {
    if (!isTauri() || !shouldCheck(Date.now(), storageGet("updateCheckedAt"), import.meta.env.DEV)) return;
    let cancelled = false;
    check()
      .then((u) => {
        storageSet("updateCheckedAt", String(Date.now()));
        if (!cancelled && u && storageGet("updateSkipped") !== u.version) setUpdate(u);
      })
      // Offline, GitHub down, no release yet: try again another day.
      .catch((e) => console.warn("[update] check failed", e));
    return () => {
      cancelled = true;
    };
  }, []);

  if (!update) return null;
  const working = phase === "downloading" || phase === "installing";

  const later = () => {
    if (!working) setUpdate(null);
  };
  const skip = () => {
    storageSet("updateSkipped", update.version);
    setUpdate(null);
  };

  const install = async () => {
    // Restarting closes the app: don't lose a scan or unsaved pages.
    const status = await api.closeStatus().catch(() => null);
    if (status?.scanning || status?.unsavedPages) {
      setPhase("busy");
      return;
    }
    setPhase("downloading");
    setPct(null);
    let total = 0;
    let got = 0;
    try {
      await update.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        else if (ev.event === "Progress") {
          got += ev.data.chunkLength;
          if (total) setPct(Math.min(100, Math.floor((got * 100) / total)));
        } else if (ev.event === "Finished") setPhase("installing");
      });
      await relaunch();
    } catch (e) {
      setDetail(typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e));
      setPhase("error");
    }
  };

  return (
    <Dialog
      open
      small
      icon="system_update"
      onClose={later}
      title={t("update.title", { version: update.version })}
      actions={
        phase === "error" ? (
          <>
            <Button variant="text" onClick={() => setUpdate(null)}>
              {t("common.close")}
            </Button>
            <Button icon="open_in_new" onClick={() => openUrl(RELEASES)}>
              {t("update.download")}
            </Button>
          </>
        ) : (
          <>
            <Button variant="text" onClick={skip} disabled={working}>
              {t("update.skip")}
            </Button>
            <Button variant="text" onClick={later} disabled={working}>
              {t("update.later")}
            </Button>
            <Button icon="restart_alt" onClick={install} busy={working} disabled={working}>
              {t("update.install")}
            </Button>
          </>
        )
      }
    >
      <p>{t("update.body", { current: update.currentVersion, version: update.version })}</p>
      {working && (
        <div className="update-progress">
          <LinearProgress label={t("update.downloading")} />
          <p className="body-s muted">
            {phase === "installing"
              ? t("update.installing")
              : pct === null
                ? t("update.downloading")
                : t("update.downloadingPct", { pct })}
          </p>
        </div>
      )}
      {phase === "busy" && <p className="update-note">{t("update.busy")}</p>}
      {phase === "error" && (
        <p className="update-note" title={detail}>
          {t("update.failed")}
        </p>
      )}
    </Dialog>
  );
}
