import { readonly, ref, shallowRef } from "vue";
import type { SkyPick } from "@/utils/sky/describe";
import type { ViewState } from "@/utils/sky/view";
import { clamp, wrapPi } from "@/utils/sky/vec";

export type { SkyPick };
/** What the real sky behind the page can show: SkyBackground falls back on anything but "ready". */
export type SkyStatus = "loading" | "ready" | "no-webgl" | "catalog-failed" | "lost";

const isOpen = ref(false);
/** The home sky is drawn and can be explored (kept by RealSky). */
const available = ref(false);
/** Where explore looks; replaced on every change so watchers fire. */
const view = shallowRef<ViewState>({ alt: 0, az: 0, fovDeg: 100 });
/** The time slider's instant; null = now. */
const time = shallowRef<Date | null>(null);
const selection = shallowRef<SkyPick | null>(null);
/** The constellation under the mouse (desktop hover), −1 for none. */
const hoverFigure = ref(-1);
/** The orbit's Moon is hidden: explore draws it (from opening until it has flown back on close). */
const moonHidden = ref(false);
/** Closing: the page stays hidden while the explore sky cross-fades back to the home sky. */
const leaving = ref(false);
/** Bumped by RealSky when the sky can no longer be drawn while exploring. */
const closeRequests = ref(0);
/** The home background's current view, kept by RealSky; explore starts from it. Plain, not reactive. */
const backdrop: ViewState = { alt: 0, az: 0, fovDeg: 100 };

let glideFrame = 0;
const ease = (t: number) => t * t * (3 - 2 * t);

/** Animates the view to a target; a new glide, a drag or a flick cancels it. */
function glide(to: Partial<ViewState>, ms = 500, done?: () => void) {
  cancelAnimationFrame(glideFrame);
  const from = view.value, t0 = performance.now();
  const dAz = wrapPi((to.az ?? from.az) - from.az);
  const step = (now: number) => {
    const t = ease(clamp((now - t0) / ms, 0, 1));
    view.value = {
      alt: from.alt + ((to.alt ?? from.alt) - from.alt) * t,
      az: from.az + dAz * t,
      fovDeg: from.fovDeg + ((to.fovDeg ?? from.fovDeg) - from.fovDeg) * t,
    };
    if (t < 1) glideFrame = requestAnimationFrame(step);
    else {
      glideFrame = 0;
      done?.();
    }
  };
  glideFrame = requestAnimationFrame(step);
}

function stopGlide() {
  cancelAnimationFrame(glideFrame);
  glideFrame = 0;
}

// ── Transitions ─────────────────────────────────────────────────────────────
// The flags below (isOpen, available, moonHidden, leaving, closeRequests) are only ever changed
// through these, so the combinations stay valid: open = Moon hidden, not leaving; close = leaving
// until `finishLeave()`, Moon hidden until `moonLanded()`.

/** Explore opens on exactly the home sky (RealSky's backdrop), the Moon handed over to explore. */
function open() {
  stopGlide();
  view.value = { alt: backdrop.alt, az: backdrop.az, fovDeg: backdrop.fovDeg };
  time.value = null;
  selection.value = null;
  leaving.value = false;
  moonHidden.value = true;
  isOpen.value = true;
}

/** Leave explore: the page stays hidden while the sky cross-fades back (until `finishLeave()`). */
function close() {
  stopGlide();
  selection.value = null;
  hoverFigure.value = -1;
  time.value = null;
  leaving.value = true;
  isOpen.value = false;
}

/** The cross-fade back to the home sky is over: the page shows again. */
function finishLeave() {
  leaving.value = false;
}

/** The Moon is back in the orbit (flown home, or never left): the orbit shows its own again. */
function moonLanded() {
  moonHidden.value = false;
}

/** Closing with nothing to animate (no frame to freeze, no Moon to fly): everything shows at once. */
function settle() {
  finishLeave();
  moonLanded();
}

/** Back to the closed state, with no animation (the page or its sky is going away). */
function reset() {
  stopGlide();
  isOpen.value = false;
  time.value = null;
  selection.value = null;
  hoverFigure.value = -1;
  settle();
}

/** RealSky: the sky can (not) be drawn, and so explored. */
function setAvailable(ok: boolean) {
  available.value = ok;
}

/** RealSky: the sky can no longer be drawn while exploring; whoever drives the route closes explore. */
function requestClose() {
  closeRequests.value++;
}

/** Explore mode's state for this window: RealSky draws it, sky/Explore.vue drives it. */
export function useSkyExplore() {
  return {
    // read-only flags: change them through the transitions
    isOpen: readonly(isOpen),
    available: readonly(available),
    moonHidden: readonly(moonHidden),
    leaving: readonly(leaving),
    closeRequests: readonly(closeRequests),
    // what the user is looking at and has picked
    view,
    time,
    selection,
    hoverFigure,
    backdrop,
    glide,
    stopGlide,
    open,
    close,
    finishLeave,
    moonLanded,
    settle,
    reset,
    setAvailable,
    requestClose,
  };
}
