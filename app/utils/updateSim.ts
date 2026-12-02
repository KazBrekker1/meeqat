// Dev-only update simulator: walks the in-app update UI without a release. useAppUpdate loads it
// on demand when the page is opened with `?update-sim=<scenario>` under `bun dev`.
//
//   desktop     · update found, download with a known size, install + restart
//   nosize      · update found, download with no size (indeterminate bar)
//   android     · update found, APK download, system installer opens
//   permission  · Android without the "install unknown apps" grant
//   fail        · download drops at 40%, then a retry succeeds
//   offline     · the check can't reach GitHub
//   uptodate    · already on the latest version

export type SimScenario = "desktop" | "nosize" | "android" | "permission" | "fail" | "offline" | "uptodate";

/** The updater's own state transitions, as the simulator may drive them. */
export interface SimHost {
  available(version: string, notes: string): void;
  upToDate(): void;
  downloading(): void;
  progress(downloaded: number, total: number | null): void;
  ready(): void;
  installing(): void;
  fail(e: unknown, kind: "check" | "download" | "permission"): void;
  /** Android without the install-unknown-apps permission. */
  permissionDenied(): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failedOnce = false;

export async function simCheck(s: SimScenario, host: SimHost): Promise<void> {
  await sleep(900);
  if (s === "offline") throw new TypeError("Failed to fetch");
  if (s === "uptodate") return host.upToDate();
  host.available("3.4.0", "• Widget caption no longer overlaps\n• Download progress on Android\n• Clearer update errors");
}

export async function simInstall(s: SimScenario, host: SimHost): Promise<void> {
  if (s === "permission" && !failedOnce) {
    failedOnce = true;
    return host.permissionDenied();
  }
  host.downloading();
  const total = 31_400_000, known = s === "nosize" ? null : total;
  for (let d = 0; d <= total; d += 1_300_000) {
    await sleep(120);
    host.progress(d, known);
    if (s === "fail" && !failedOnce && d > total * 0.4) {
      failedOnce = true;
      return host.fail(new Error("error sending request for url"), "download");
    }
  }
  host.progress(total, known);
  if (s === "android" || s === "permission") return host.ready();
  host.installing();
}
