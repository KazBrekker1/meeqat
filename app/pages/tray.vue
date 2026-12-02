<template>
  <!-- Height follows the content: fitWindowToContent() resizes the popover window, so
       nothing ever scrolls (Tauri has no native fit-to-content window option). -->
  <div ref="rootEl" class="w-full">
    <CelestialSkyBackground :stars="34" :seed="11" scrim="top" :lat="coords.lat" :lng="coords.lng">
      <div class="flex flex-col gap-2 p-3 text-white">
        <!-- Header (draggable): place · Hijri date, close -->
        <div class="flex items-center gap-1.5 cursor-move select-none" @mousedown="startDrag">
          <UIcon name="lucide:map-pin" class="size-3 text-amber-300 shrink-0" />
          <span v-if="city" dir="auto" class="text-xs font-semibold truncate">{{ city }}</span>
          <span v-if="hijriDate" class="text-[11px] text-white/50 truncate">· {{ hijriDate }}</span>
          <UButton icon="lucide:x" variant="ghost" color="neutral" size="xs" class="ms-auto -me-1 text-white/50" aria-label="Close" @click="closeOverlay" @mousedown.stop />
        </div>

        <!-- Orbit (unchanged component) -->
        <div class="flex justify-center">
          <OrbitBumps
            v-if="orbitPrayers.length"
            :prayers="orbitPrayers"
            :time="nowHHMM"
            :now-seconds="nowSec"
            :moon-phase="moonPhase"
            :size="180"
            :lat="coords.lat"
            :lng="coords.lng"
          >
            <!-- Flat moon until the map is decoded (after first paint), then the real one -->
            <div ref="trayMoon"><CelestialMoonSphere :phase="moonPhase" :lat="coords.lat" :lng="coords.lng" :size="108" :disc="(0.42 * 0.92) / 0.6" /></div>
          </OrbitBumps>
          <div v-else class="flex flex-col items-center gap-2 py-2 text-center">
            <!-- 112 px canvas (glow room) in the old 72 px box: same layout, same 66 px disc -->
            <div ref="trayMoon" class="-m-5"><CelestialMoonSphere :phase="moonPhase" :lat="coords.lat" :lng="coords.lng" :size="112" :disc="66 / 112" /></div>
            <p class="text-xs text-white/60 max-w-[200px]">Choose a location in Meeqat to see prayer times here.</p>
          </div>
        </div>

        <!-- Every prayer at once in one row, instead of a scrolling list -->
        <div v-if="decoratedPrayers.length" class="grid gap-1" :style="{ gridTemplateColumns: `repeat(${decoratedPrayers.length}, minmax(0, 1fr))` }">
          <div
            v-for="prayer in decoratedPrayers"
            :key="prayer.key"
            class="rounded-lg py-1 text-center"
            :class="prayer.isNext ? 'bg-amber-300/15 ring-1 ring-inset ring-amber-300/40' : prayer.isPast ? 'bg-white/[0.04] opacity-45' : 'bg-white/[0.05]'"
          >
            <div class="text-[10px] leading-tight" :class="prayer.isNext ? 'text-amber-300' : 'text-white/55'">{{ prayer.label }}</div>
            <div class="text-[13px] font-semibold tabular-nums leading-snug" :class="prayer.isNext && 'text-amber-300'">{{ prayer.time }}</div>
          </div>
        </div>

        <!-- Only when the chosen city's UTC offset differs from this device's -->
        <p v-if="timezoneNote && decoratedPrayers.length" class="text-[10px] leading-tight text-white/40 text-center">{{ timezoneNote }}</p>

        <!-- Pray Together: the most relevant active call (pushed by the Rust listener) -->
        <div v-if="call" class="flex flex-col gap-1.5 rounded-lg bg-white/[0.06] p-2 ring-1 ring-inset ring-white/10">
          <div class="flex items-center gap-1.5 min-w-0">
            <UIcon name="lucide:users" class="size-3.5 text-amber-300 shrink-0" />
            <span dir="auto" class="text-xs font-semibold truncate">{{ callTitle }}</span>
            <span v-if="otherCalls" class="ms-auto shrink-0 text-[10px] text-white/45">+{{ otherCalls }} more</span>
          </div>
          <div class="flex items-center gap-1.5 text-[11px] leading-tight text-white/55 min-w-0">
            <span dir="auto" class="truncate">{{ call.organizerName || "Someone" }} · {{ call.going }} going</span>
            <span class="ms-auto shrink-0" :class="call.status === 'finalized' ? 'text-amber-300' : 'text-white/45'">{{ callStatus }}</span>
          </div>
          <div class="flex items-center gap-1.5">
            <UButton label="Open" size="xs" color="neutral" variant="soft" class="flex-1 justify-center" @click="openCall" />
            <div v-if="call.joined" class="flex flex-1 items-center justify-center gap-1 text-xs font-medium text-emerald-300">
              <UIcon name="lucide:check" class="size-3.5" /> Going
            </div>
            <UButton v-else :label="joinError ? 'Retry' : 'Join'" size="xs" color="primary" class="flex-1 justify-center" :loading="joining" @click="joinCall" />
          </div>
        </div>

        <!-- Actions -->
        <div class="flex items-center gap-1.5">
          <UButton label="Open Meeqat" size="sm" color="neutral" variant="soft" class="flex-1 justify-center" @click="openApp" />
          <UButton icon="lucide:power" size="sm" color="neutral" variant="ghost" class="text-white/55" aria-label="Quit Meeqat" @click="quitApp" />
        </div>
      </div>
    </CelestialSkyBackground>
  </div>
</template>

<script lang="ts" setup>
definePageMeta({
  layout: false,
  middleware: "desktop-only",
});

useHead({
  htmlAttrs: { class: 'dark' }
});

import { WebviewWindow, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { currentMonitor } from "@tauri-apps/api/window";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { MAIN_PRAYER_KEYS_SET } from "@/constants/prayers";
import { moonPhase as lunarPhase } from "@/utils/moon/lunar";
import { formatHijriVerbose } from "@/utils/hijri";
import { getDateKey, pad2 } from "@/utils/time";
import { flagPrayers, indexOfNextToday } from "@/utils/prayerClock";
import type { PrayerTimingItem, TrayUpdatePayload } from "@/utils/types";
import { formatClock, prayerName } from "@/utils/together";
import type { NativeActiveCall } from "@/utils/togetherNative";
import { cue, loadSoundsPreference } from "@/utils/sounds";


const pushedHijriDate = ref<string>("");
const city = ref<string>("");
const countryCode = ref<string>("");
const timezoneNote = ref<string>("");
const prayers = ref<PrayerTimingItem[]>([]);
const upcomingDays = ref<Record<string, PrayerTimingItem[]>>({});
const coords = ref<{ lat: number | null; lng: number | null }>({ lat: null, lng: null });

// --- Local clock ---------------------------------------------------------
// The tray derives countdown / next-prayer / Hijri date / moon phase LOCALLY from
// a ticking clock rather than from a per-second push by the main window. The main
// window's timer is throttled/paused while it's hidden (exactly when the tray is in
// use). The tray webview is live whenever it's shown, so its own clock + the 7-day
// snapshot keep everything current even across midnight.
const localNow = ref<Date>(new Date());
let clockId: ReturnType<typeof setInterval> | null = null;
const nowSec = computed(() => {
  const d = localNow.value;
  return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
});
const todayDateKey = computed(() => getDateKey(localNow.value));

const hhmm = (min: number) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;

const hijriDate = computed(() => {
  void todayDateKey.value;
  return formatHijriVerbose(localNow.value) ?? pushedHijriDate.value;
});

const moonPhase = computed(() => lunarPhase(localNow.value));

// Today's prayers from the 7-day cache when available (rolls over at midnight while
// the main window stays hidden), falling back to the last pushed single-day list.
const activePrayers = computed(() => {
  const forToday = upcomingDays.value[todayDateKey.value];
  return forToday?.length ? forToday : prayers.value;
});

// Prayers decorated with LOCAL next/past flags (overriding any stale pushed flags).
const decoratedPrayers = computed(() => {
  const list = activePrayers.value.filter((p) => typeof p.minutes === "number");
  // All passed → next is tomorrow's first.
  return flagPrayers(list, indexOfNextToday(list, nowSec.value));
});

const orbitPrayers = computed(() =>
  decoratedPrayers.value.map((p) => ({
    key: p.key.toLowerCase(),
    time: hhmm(p.minutes as number),
    isNext: p.isNext,
    isPast: p.isPast,
  }))
);

// "Now" position for the orbit, from the local clock.
const nowHHMM = computed(() => hhmm(Math.floor(nowSec.value / 60)));

// The real sky behind the popover is pinned to the Moon (disc radius in CSS px: 108 × 0.644 / 2 in
// the orbit, 66 / 2 without times).
const trayMoon = ref<HTMLElement | null>(null);
watch(
  [trayMoon, () => orbitPrayers.value.length > 0],
  ([el, inOrbit], prev) => {
    if (prev?.[0] && prev[0] !== el) clearSkyAnchor(prev[0]);
    setSkyAnchor(el, inOrbit ? (108 * (0.42 * 0.92)) / 0.6 / 2 : 33);
  },
  { immediate: true, flush: "post" },
);

// --- Pray Together call card ------------------------------------------------
// Rust (src-tauri/src/together.rs) owns the realtime connection and sends the active
// calls, most relevant first; the card shows the first. Never fetched from here.
const calls = ref<NativeActiveCall[]>([]);
const call = computed(() => calls.value[0] ?? null);
const otherCalls = computed(() => Math.max(0, calls.value.length - 1));
const callTitle = computed(() =>
  call.value ? [prayerName(call.value.prayer), call.value.place].filter(Boolean).join(" · ") : "",
);
const callStatus = computed(() => {
  const c = call.value;
  if (!c) return "";
  if (c.status !== "finalized") return "Open";
  return c.meetAt ? `Finalized · ${formatClock(c.meetAt)}` : "Finalized";
});
const joining = ref(false);
const joinError = ref(false);

async function joinCall() {
  const c = call.value;
  if (!c || joining.value) return;
  joining.value = true;
  joinError.value = false;
  try {
    await invoke("together_join_call", { callId: c.id });
    // Settings live in the main window; read the shared store for the current choice.
    void loadSoundsPreference().then(() => cue("callJoined"));
  } catch (e) {
    joinError.value = true;
    console.error("[TrayPage] Failed to join call:", e);
  } finally {
    joining.value = false;
  }
}

async function openCall() {
  const c = call.value;
  if (!c) return;
  try {
    await invoke("together_open_room", { roomId: c.roomId });
  } catch (e) {
    console.error("[TrayPage] Failed to open room:", e);
  }
}

// --- Fit the popover window to its content --------------------------------
// Tauri 2.11 still has no fit-to-content window option (tauri#12420), so measure the
// content and resize. Runs while hidden too: Rust (tray.rs) reads the window's size at
// show time, so placement under the tray icon always uses the current height.
const TRAY_WIDTH = 280;
const rootEl = ref<HTMLElement | null>(null);
let lastHeight = 0;
let resizeObserver: ResizeObserver | null = null;

async function fitWindowToContent() {
  const el = rootEl.value;
  if (!el) return;
  let height = Math.ceil(el.getBoundingClientRect().height);
  try {
    // Never taller than the screen's work area (menu bar / taskbar excluded).
    const monitor = await currentMonitor();
    if (monitor) height = Math.min(height, Math.floor(monitor.workArea.size.height / monitor.scaleFactor) - 16);
  } catch {
    // monitor info unavailable — use the measured height as-is
  }
  if (!height || Math.abs(height - lastHeight) < 1) return;
  lastHeight = height;
  try {
    await getCurrentWebviewWindow().setSize(new LogicalSize(TRAY_WIDTH, height));
  } catch (e) {
    console.error("[TrayPage] Failed to fit window to content:", e);
  }
}

let unlistenSnapshot: UnlistenFn | null = null;
let unlistenShown: UnlistenFn | null = null;
let unlistenFocus: UnlistenFn | null = null;
let unlistenCalls: UnlistenFn | null = null;

onMounted(async () => {
  if (rootEl.value) {
    resizeObserver = new ResizeObserver(() => fitWindowToContent());
    resizeObserver.observe(rootEl.value);
  }

  // Local 1s clock — keeps countdown/next/since live whenever the popover is open,
  // independent of the main window's (throttled) push.
  localNow.value = new Date();
  clockId = setInterval(() => {
    localNow.value = new Date();
  }, 1000);

  // Resync the clock whenever the popover gains focus (throttled timers drift while hidden).
  unlistenFocus = await getCurrentWebviewWindow().onFocusChanged(({ payload: focused }) => {
    if (focused) {
      localNow.value = new Date(); // resync immediately on show
    }
  });

  // Data, fastest source first so the popover is never blank:
  // 1) the last snapshot this page saw (localStorage) paints immediately on launch;
  // 2) Rust's copy of the main window's latest snapshot (always current in-session);
  // 3) live snapshot pushes whenever the schedule, city or settings change.
  try {
    const cached = localStorage.getItem(SNAPSHOT_KEY);
    if (cached) applyPayload(JSON.parse(cached));
  } catch {
    // ignore a corrupt cache
  }
  unlistenSnapshot = await listen<TrayUpdatePayload>("meeqat:tray:snapshot", ({ payload }) => {
    applyPayload(payload);
    saveSnapshot(payload);
  });
  unlistenShown = await listen("meeqat:tray:shown", () => {
    localNow.value = new Date();
  });
  try {
    const snapshot = await invoke<TrayUpdatePayload | null>("get_tray_snapshot");
    if (snapshot) {
      applyPayload(snapshot);
      saveSnapshot(snapshot);
    }
  } catch {
    // not in Tauri
  }

  // Active Pray Together calls: live pushes, plus Rust's current copy on load.
  unlistenCalls = await listen<NativeActiveCall[]>("together:calls", ({ payload }) => {
    calls.value = payload ?? [];
  });
  try {
    calls.value = await invoke<NativeActiveCall[]>("together_get_calls");
  } catch {
    // not in Tauri
  }
});

const SNAPSHOT_KEY = "meeqat:tray-snapshot";

function saveSnapshot(payload: TrayUpdatePayload) {
  if (!payload?.timingsList?.length) return; // keep the last complete snapshot cached
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // storage full / unavailable
  }
}

// We only consume the slowly-changing data (prayer times, dates, place);
// countdown/next/Hijri/moon phase are derived locally from the tray's own clock.
function applyPayload(payload: TrayUpdatePayload) {
  if (!payload) return;
  if (payload.hijriDate) pushedHijriDate.value = payload.hijriDate;
  if (payload.city) city.value = payload.city;
  if (payload.countryCode !== undefined) countryCode.value = payload.countryCode;
  if (payload.lat !== undefined && payload.lng !== undefined) coords.value = { lat: payload.lat, lng: payload.lng };
  // An empty list means "not loaded yet" (the main window can report the place and
  // date before the times arrive) — never let it wipe the times already shown.
  const incoming = payload.timingsList?.filter((p) => MAIN_PRAYER_KEYS_SET.has(p.key));
  if (incoming?.length) {
    prayers.value = incoming;
    // Sent with every full snapshot (null when it doesn't apply).
    timezoneNote.value = payload.timezoneNote ?? "";
  }
  if (payload.upcomingDays && Object.keys(payload.upcomingDays).length) {
    upcomingDays.value = payload.upcomingDays;
  }
  // Fallback: parse Hijri date from dateLine if individual field not provided
  if (payload.dateLine && !payload.hijriDate) {
    for (const part of payload.dateLine.split(" | ")) {
      if (part.startsWith("Hijri: ")) pushedHijriDate.value = part.replace("Hijri: ", "");
    }
  }
}

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  if (clockId) clearInterval(clockId);
  unlistenSnapshot?.();
  unlistenShown?.();
  unlistenCalls?.();
  if (unlistenFocus) {
    unlistenFocus();
  }
});

async function startDrag() {
  try {
    await getCurrentWebviewWindow().startDragging();
  } catch (e) {
    console.error("[TrayPage] Failed to start dragging:", e);
  }
}

// The popover is shown, placed and hidden in Rust (src-tauri/src/tray.rs; an NSPanel on macOS so it
// can appear over full-screen apps): the page only asks it to hide.
async function closeOverlay() {
  try {
    await invoke("hide_tray_popover");
  } catch (e) {
    console.error("[TrayPage] Failed to hide popover:", e);
  }
}

async function openApp() {
  await closeOverlay();
  const main = await WebviewWindow.getByLabel("main") || WebviewWindow.getCurrent();
  await main.show();
  await main.setFocus();
}

async function quitApp() {
  try {
    await invoke("quit_app");
  } catch (error) {
    console.error("Failed to quit:", error);
  }
}
</script>

<style>
html, body, #__nuxt {
  background: #0a0e22 !important;
  margin: 0 !important;
  padding: 0 !important;
}
</style>
