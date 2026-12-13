<template>
  <!-- Transparent steady-size host window (Rust, src-tauri/src/tray.rs): clicking the transparent
       shadow gutter outside the floating card closes the panel immediately. -->
  <div
    class="tp"
    :data-edge="edge"
    :data-open="open ? '' : undefined"
    :data-placing="placing ? '' : undefined"
    :style="{ '--tp-ox': `${originX}px` }"
    @mousedown.self="closeOverlay"
  >
    <div ref="panelEl" class="tp__panel" role="dialog" aria-label="Meeqat" :inert="!open || undefined">
      <CelestialSkyBackground :stars="40" :seed="11" scrim="none" :lat="coords.lat" :lng="coords.lng">
        <!-- Soft vertical scrim: keeps the real night sky luminous behind the Moon and orbit,
             and deepens smoothly under the prayer row and footer for crisp contrast. -->
        <div class="tp__scrim" aria-hidden="true" />

        <div class="tp__content">
          <!-- Header: place & Hijri date on the left, next-prayer focus pill on the right. -->
          <header class="tp__head">
            <div class="tp__place">
              <div class="tp__city-row">
                <UIcon name="lucide:map-pin" class="size-3 text-amber-300/85 shrink-0" />
                <span dir="auto" class="tp__city">{{ city || "Meeqat" }}</span>
              </div>
              <p v-if="hijriDate" class="tp__hijri">{{ hijriDate }}</p>
            </div>

            <div v-if="nextPrayer" class="tp__next-pill" aria-label="Next prayer">
              <span class="tp__next-dot" aria-hidden="true" />
              <span class="tp__next-name">{{ nextPrayer.label }}</span>
              <span class="tp__next-time">
                <span>{{ nextPrayer.parts.clock }}</span>
                <span v-if="nextPrayer.parts.meridiem" class="tp__ampm">{{ nextPrayer.parts.meridiem }}</span>
              </span>
            </div>
          </header>

          <!-- Scrollable middle on short displays; header and footer stay pinned. -->
          <div ref="bodyEl" class="tp__body">
            <!-- Celestial orbit centerpiece (224 px unlocks the crisp two-line curved countdown). -->
            <div class="tp__orbit">
              <OrbitBumps
                v-if="orbitPrayers.length"
                :prayers="orbitPrayers"
                :time="nowHHMM"
                :now-seconds="nowSec"
                :moon-phase="moonPhase"
                :size="ORBIT_SIZE"
                :lat="coords.lat"
                :lng="coords.lng"
              >
                <div ref="trayMoon">
                  <CelestialMoonSphere
                    :phase="moonPhase"
                    :lat="coords.lat"
                    :lng="coords.lng"
                    :size="MOON_CANVAS"
                    :disc="MOON_DISC"
                  />
                </div>
              </OrbitBumps>

              <div v-else class="tp__empty">
                <div ref="trayMoon" class="-m-4">
                  <CelestialMoonSphere
                    :phase="moonPhase"
                    :lat="coords.lat"
                    :lng="coords.lng"
                    :size="124"
                    :disc="72 / 124"
                  />
                </div>
                <p class="tp__empty-text">Choose a location in Meeqat to see today’s prayer times.</p>
                <button type="button" class="tp__btn tp__btn--pri" @click="openApp">Choose location</button>
              </div>
            </div>

            <!-- All five prayers in one spacious row across the 344 px card. -->
            <section v-if="decoratedPrayers.length" class="tp__prayers">
              <div
                class="tp__grid"
                :style="{ gridTemplateColumns: `repeat(${decoratedPrayers.length}, minmax(0, 1fr))` }"
              >
                <div
                  v-for="prayer in decoratedPrayers"
                  :key="prayer.key"
                  class="tp__cell"
                  :data-next="prayer.isNext ? '' : undefined"
                  :data-past="prayer.isPast ? '' : undefined"
                >
                  <span class="tp__cell-label">{{ prayer.label }}</span>
                  <span class="tp__cell-time">
                    <span class="tp__clock">{{ prayer.parts.clock }}</span>
                    <span v-if="prayer.parts.meridiem" class="tp__ampm">{{ prayer.parts.meridiem }}</span>
                  </span>
                </div>
              </div>
              <p v-if="timezoneNote" class="tp__tz">{{ timezoneNote }}</p>
            </section>

            <!-- Pray Together: most relevant active call pushed by the Rust listener. -->
            <section v-if="call" class="tp__sec tp__sec--div">
              <div class="tp__call-row">
                <span class="tp__tile" aria-hidden="true">
                  <UIcon name="lucide:users" class="size-3.5" />
                </span>
                <div class="tp__call-text">
                  <div class="tp__call-title-row">
                    <span dir="auto" class="tp__call-title">{{ callTitle }}</span>
                    <span v-if="otherCalls" class="tp__call-more">+{{ otherCalls }}</span>
                  </div>
                  <p class="tp__call-sub">
                    <span dir="auto">{{ call.organizerName || "Someone" }} · {{ call.going }} going</span>
                    <span class="tp__call-sep">·</span>
                    <span :class="call.status === 'finalized' ? 'text-amber-300/90' : ''">{{ callStatus }}</span>
                  </p>
                </div>
              </div>
              <div class="tp__call-actions">
                <button type="button" class="tp__btn tp__btn--grow" @click="openCall">Open</button>
                <div v-if="call.joined" class="tp__joined">
                  <UIcon name="lucide:check" class="size-3.5" /> Going
                </div>
                <button
                  v-else
                  type="button"
                  class="tp__btn tp__btn--pri tp__btn--grow"
                  :disabled="joining"
                  @click="joinCall"
                >
                  {{ joining ? "Joining…" : joinError ? "Retry" : "Join" }}
                </button>
              </div>
            </section>
          </div>

          <!-- Sleek native footer bar (matches macOS menu-bar popover proportions). -->
          <footer class="tp__foot">
            <button type="button" class="tp__fbtn" @click="openApp">
              <UIcon name="lucide:app-window" class="size-3.5" />
              <span>Open Meeqat</span>
            </button>
            <span class="tp__spacer" />
            <button
              type="button"
              class="tp__icon-btn"
              title="Settings"
              aria-label="Open Settings"
              @click="openSettings"
            >
              <UIcon name="lucide:settings-2" class="size-3.5" />
            </button>
            <button
              type="button"
              class="tp__icon-btn tp__icon-btn--danger"
              title="Quit Meeqat"
              aria-label="Quit Meeqat"
              @click="quitApp"
            >
              <UIcon name="lucide:power" class="size-3.5" />
            </button>
          </footer>
        </div>
      </CelestialSkyBackground>
    </div>
  </div>
</template>

<script lang="ts" setup>
definePageMeta({
  layout: false,
  middleware: "desktop-only",
});

useHead({
  htmlAttrs: { class: "dark" },
});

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
import { getPlatform } from "@/utils/platform";

interface TrayShowPayload {
  edge: "top" | "bottom";
  originX: number;
}

const ORBIT_SIZE = 220;
const MOON_CANVAS = 132;
const MOON_DISC = (0.42 * 0.92) / 0.6;
const SNAPSHOT_KEY = "meeqat:tray-snapshot";

function splitTime(raw: string): { clock: string; meridiem: string } {
  const m = raw.trim().match(/^(\d{1,2}:\d{2})\s*(.+)?$/);
  if (!m) return { clock: raw, meridiem: "" };
  const meridiem = (m[2] ?? "").trim();
  const clock = meridiem ? m[1]!.replace(/^0(\d:)/, "$1") : m[1]!;
  return { clock, meridiem };
}

// --- Panel presentation & motion state ------------------------------------
const open = ref(false);
const placing = ref(false);
const edge = ref<"top" | "bottom">("top");
const originX = ref(196);
const panelEl = ref<HTMLElement | null>(null);
const bodyEl = ref<HTMLElement | null>(null);

let showSeq = 0;

async function onShow(payload: TrayShowPayload) {
  const mine = ++showSeq;
  localNow.value = new Date();
  placing.value = true;
  edge.value = payload.edge;
  originX.value = payload.originX;
  await nextTick();
  if (mine !== showSeq) return;
  // Reading layout commits the closed transform at the new edge/origin so opening springs from it.
  void panelEl.value?.offsetHeight;
  placing.value = false;
  open.value = true;
}

function onHide() {
  showSeq++;
  open.value = false;
}

// --- Schedule & place state -----------------------------------------------
const pushedHijriDate = ref<string>("");
const city = ref<string>("");
const countryCode = ref<string>("");
const timezoneNote = ref<string>("");
const prayers = ref<PrayerTimingItem[]>([]);
const upcomingDays = ref<Record<string, PrayerTimingItem[]>>({});
const coords = ref<{ lat: number | null; lng: number | null }>({ lat: null, lng: null });

// --- Local clock ----------------------------------------------------------
// The tray derives countdown, next-prayer, Hijri date and moon phase locally from
// its own ticking clock + the 7-day rolling snapshot, so it stays current even
// while the main window is hidden/throttled and across midnight.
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

const activePrayers = computed(() => {
  const forToday = upcomingDays.value[todayDateKey.value];
  return forToday?.length ? forToday : prayers.value;
});

const decoratedPrayers = computed(() => {
  const list = activePrayers.value
    .filter((p) => typeof p.minutes === "number")
    .slice()
    .sort((a, b) => (a.minutes as number) - (b.minutes as number));
  return flagPrayers(list, indexOfNextToday(list, nowSec.value)).map((p) => ({
    ...p,
    parts: splitTime(p.time),
  }));
});

const nextPrayer = computed(() => decoratedPrayers.value.find((p) => p.isNext) ?? null);

const orbitPrayers = computed(() =>
  decoratedPrayers.value.map((p) => ({
    key: p.key.toLowerCase(),
    time: hhmm(p.minutes as number),
    isNext: p.isNext,
    isPast: p.isPast,
  })),
);

const nowHHMM = computed(() => hhmm(Math.floor(nowSec.value / 60)));

// Pin the real night sky to the Moon's exact disc centre and radius.
const trayMoon = ref<HTMLElement | null>(null);
watch(
  [trayMoon, () => orbitPrayers.value.length > 0],
  ([el, inOrbit], prev) => {
    if (prev?.[0] && prev[0] !== el) clearSkyAnchor(prev[0]);
    setSkyAnchor(el, inOrbit ? (MOON_CANVAS * MOON_DISC) / 2 : 36);
  },
  { immediate: true, flush: "post" },
);

// --- Pray Together active call --------------------------------------------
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

// Smoothly glide card height when a Pray Together call or timezone note appears/disappears.
useHeightGlide(bodyEl, () => `${Boolean(call.value)}|${Boolean(timezoneNote.value)}|${orbitPrayers.value.length > 0}`);

async function joinCall() {
  const c = call.value;
  if (!c || joining.value) return;
  joining.value = true;
  joinError.value = false;
  try {
    await invoke("together_join_call", { callId: c.id });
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

// --- Lifecycle & Tauri event listeners ------------------------------------
let unlistenShow: UnlistenFn | null = null;
let unlistenHide: UnlistenFn | null = null;
let unlistenSnapshot: UnlistenFn | null = null;
let unlistenCalls: UnlistenFn | null = null;

function onKeyDown(e: KeyboardEvent) {
  if (e.key === "Escape" && open.value) {
    e.preventDefault();
    void closeOverlay();
  }
}

onMounted(async () => {
  window.addEventListener("keydown", onKeyDown);

  localNow.value = new Date();
  clockId = setInterval(() => {
    localNow.value = new Date();
  }, 1000);

  // Fastest data source first so the popover is never blank.
  try {
    const cached = localStorage.getItem(SNAPSHOT_KEY);
    if (cached) applyPayload(JSON.parse(cached));
  } catch {
    // ignore corrupt cache
  }

  if (getPlatform() !== "desktop") {
    // Browser preview fallback
    open.value = true;
    return;
  }

  unlistenShow = await listen<TrayShowPayload>("meeqat:tray:show", ({ payload }) => {
    void onShow(payload);
  });
  unlistenHide = await listen("meeqat:tray:hide", onHide);
  unlistenSnapshot = await listen<TrayUpdatePayload>("meeqat:tray:snapshot", ({ payload }) => {
    applyPayload(payload);
    saveSnapshot(payload);
  });
  unlistenCalls = await listen<NativeActiveCall[]>("together:calls", ({ payload }) => {
    calls.value = payload ?? [];
  });

  try {
    const [snapshot, activeCalls, placement] = await Promise.all([
      invoke<TrayUpdatePayload | null>("get_tray_snapshot").catch(() => null),
      invoke<NativeActiveCall[]>("together_get_calls").catch(() => [] as NativeActiveCall[]),
      invoke<TrayShowPayload | null>("get_tray_placement").catch(() => null),
    ]);
    if (snapshot) {
      applyPayload(snapshot);
      saveSnapshot(snapshot);
    }
    calls.value = activeCalls ?? [];
    // Opened before this webview finished hydrating: catch up immediately.
    if (placement) void onShow(placement);
  } catch {
    // not in Tauri
  }
});

function saveSnapshot(payload: TrayUpdatePayload) {
  if (!payload?.timingsList?.length) return;
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // storage full / unavailable
  }
}

function applyPayload(payload: TrayUpdatePayload) {
  if (!payload) return;
  if (payload.hijriDate) pushedHijriDate.value = payload.hijriDate;
  if (payload.city) city.value = payload.city;
  if (payload.countryCode !== undefined) countryCode.value = payload.countryCode;
  if (payload.lat !== undefined && payload.lng !== undefined) coords.value = { lat: payload.lat, lng: payload.lng };
  const incoming = payload.timingsList?.filter((p) => MAIN_PRAYER_KEYS_SET.has(p.key));
  if (incoming?.length) {
    prayers.value = incoming;
    timezoneNote.value = payload.timezoneNote ?? "";
  }
  if (payload.upcomingDays && Object.keys(payload.upcomingDays).length) {
    upcomingDays.value = payload.upcomingDays;
  }
  if (payload.dateLine && !payload.hijriDate) {
    for (const part of payload.dateLine.split(" | ")) {
      if (part.startsWith("Hijri: ")) pushedHijriDate.value = part.replace("Hijri: ", "");
    }
  }
}

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeyDown);
  if (clockId) clearInterval(clockId);
  unlistenShow?.();
  unlistenHide?.();
  unlistenSnapshot?.();
  unlistenCalls?.();
});

async function closeOverlay() {
  try {
    await invoke("hide_tray_popover");
  } catch (e) {
    console.error("[TrayPage] Failed to hide popover:", e);
  }
}

async function openApp() {
  try {
    await invoke("tray_open_app", { section: null });
  } catch (e) {
    console.error("[TrayPage] Failed to open app:", e);
  }
}

async function openSettings() {
  try {
    await invoke("tray_open_app", { section: "settings" });
  } catch (e) {
    console.error("[TrayPage] Failed to open settings:", e);
  }
}

async function quitApp() {
  try {
    await invoke("quit_app");
  } catch (error) {
    console.error("[TrayPage] Failed to quit:", error);
  }
}
</script>

<style>
html,
body,
#__nuxt {
  background: transparent !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
}
</style>

<style scoped>
/* Transparent host gutter: 24 px each side and 44 px past the far edge for the card's drop shadow. */
.tp {
  --ease-standard: cubic-bezier(0.2, 0, 0, 1);
  --ease-emphasized: cubic-bezier(0.2, 0.8, 0.2, 1);
  --ease-exit: cubic-bezier(0.4, 0, 1, 1);
  position: fixed;
  inset: 0;
  overflow: hidden;
  -webkit-user-select: none;
  user-select: none;
}

/* Floating card: compositor-only open/close (transform + opacity) springing from the clicked icon. */
.tp__panel {
  position: absolute;
  inset-inline-start: 24px;
  width: 344px;
  max-width: calc(100% - 16px);
  max-height: calc(100% - 50px);
  border-radius: 15px;
  overflow: hidden;
  background: #080c1e;
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.11) inset,
    0 0 0 1px rgba(255, 255, 255, 0.13) inset,
    0 20px 46px -12px rgba(0, 0, 0, 0.84),
    0 4px 14px -4px rgba(0, 0, 0, 0.5);
  color: rgba(255, 255, 255, 0.94);
  opacity: 0;
  pointer-events: none;
  transform: translateY(var(--tp-shift, -6px)) scale(0.97);
  transition:
    opacity 110ms var(--ease-exit),
    transform 120ms var(--ease-exit);
}
.tp[data-edge="top"] .tp__panel {
  --tp-shift: -6px;
  top: 6px;
  transform-origin: calc(var(--tp-ox, 196px) - 24px) top;
}
.tp[data-edge="bottom"] .tp__panel {
  --tp-shift: 6px;
  bottom: 12px;
  transform-origin: calc(var(--tp-ox, 196px) - 24px) bottom;
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.11) inset,
    0 0 0 1px rgba(255, 255, 255, 0.13) inset,
    0 8px 18px -6px rgba(0, 0, 0, 0.72),
    0 -6px 26px -8px rgba(0, 0, 0, 0.48);
}
.tp[data-open] .tp__panel {
  opacity: 1;
  pointer-events: auto;
  transform: none;
  transition:
    opacity 140ms var(--ease-standard),
    transform 220ms var(--ease-emphasized);
}
.tp[data-placing] .tp__panel {
  transition: none;
}

.tp__scrim {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(
    180deg,
    rgba(6, 9, 25, 0.18) 0%,
    rgba(6, 9, 25, 0.02) 34%,
    rgba(8, 12, 30, 0.72) 64%,
    rgba(8, 12, 30, 0.95) 86%
  );
}

.tp__content {
  position: relative;
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 50px);
}

/* Header */
.tp__head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px 2px;
}
.tp__place {
  min-width: 0;
  flex: 1;
}
.tp__city-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.tp__city {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.25;
  color: rgba(255, 255, 255, 0.95);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp__hijri {
  margin: 2px 0 0;
  padding-inline-start: 17px;
  font-size: 11px;
  line-height: 1.25;
  color: rgba(255, 255, 255, 0.5);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tp__next-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  background: rgba(252, 211, 77, 0.11);
  box-shadow: 0 0 0 1px rgba(252, 211, 77, 0.24) inset;
  font-size: 11.5px;
  line-height: 1;
}
.tp__next-dot {
  width: 5px;
  height: 5px;
  border-radius: 9999px;
  background: #fcd34d;
  box-shadow: 0 0 6px rgba(252, 211, 77, 0.85);
}
.tp__next-name {
  color: rgba(253, 230, 138, 0.85);
  font-weight: 500;
}
.tp__next-time {
  display: inline-flex;
  align-items: baseline;
  gap: 1.5px;
  color: #fde68a;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* Body */
.tp__body {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.tp__orbit {
  display: flex;
  justify-content: center;
  margin-top: -12px;
  margin-bottom: -4px;
  padding: 0 12px;
}

.tp__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 20px 16px 18px;
  text-align: center;
}
.tp__empty-text {
  margin: 0;
  max-width: 220px;
  font-size: 12px;
  line-height: 1.4;
  color: rgba(255, 255, 255, 0.62);
}

/* Prayer strip */
.tp__prayers {
  padding: 4px 12px 10px;
}
.tp__grid {
  display: grid;
  gap: 5px;
}
.tp__cell {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  padding: 6px 2px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.05);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.07) inset;
  text-align: center;
  transition: background-color 140ms var(--ease-standard);
}
.tp__cell[data-next] {
  background: rgba(252, 211, 77, 0.13);
  box-shadow:
    0 1px 0 rgba(254, 243, 199, 0.14) inset,
    0 0 0 1px rgba(252, 211, 77, 0.36) inset;
}
.tp__cell[data-past] {
  background: rgba(255, 255, 255, 0.025);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
  opacity: 0.44;
}
.tp__cell-label {
  font-size: 10px;
  font-weight: 500;
  line-height: 1.2;
  color: rgba(255, 255, 255, 0.56);
  white-space: nowrap;
}
.tp__cell[data-next] .tp__cell-label {
  color: rgba(253, 230, 138, 0.9);
}
.tp__cell-time {
  display: inline-flex;
  align-items: baseline;
  justify-content: center;
  gap: 1.5px;
  white-space: nowrap;
  line-height: 1.25;
  color: rgba(255, 255, 255, 0.94);
}
.tp__clock {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
}
.tp__ampm {
  font-size: 8.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.01em;
  opacity: 0.62;
}
.tp__cell[data-next] .tp__cell-time {
  color: #fde68a;
}
.tp__cell[data-next] .tp__ampm {
  opacity: 0.85;
}
.tp__tz {
  margin: 7px 0 0;
  font-size: 10.5px;
  line-height: 1.25;
  color: rgba(255, 255, 255, 0.42);
  text-align: center;
}

/* Divided sections (Pray Together active call) */
.tp__sec {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px 12px;
}
.tp__sec--div {
  border-top: 1px solid rgba(255, 255, 255, 0.09);
}
.tp__call-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.tp__tile {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 9px;
  background: rgba(252, 211, 77, 0.13);
  color: #fcd34d;
}
.tp__call-text {
  min-width: 0;
  flex: 1;
}
.tp__call-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.tp__call-title {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.3;
  color: rgba(255, 255, 255, 0.95);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp__call-more {
  flex: none;
  margin-inline-start: auto;
  font-size: 10.5px;
  color: rgba(255, 255, 255, 0.45);
}
.tp__call-sub {
  margin: 1px 0 0;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  line-height: 1.25;
  color: rgba(255, 255, 255, 0.52);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp__call-sep {
  opacity: 0.45;
}
.tp__call-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.tp__joined {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 27px;
  border-radius: 7px;
  background: rgba(52, 211, 153, 0.12);
  color: #6ee7b7;
  font-size: 11.5px;
  font-weight: 600;
}

/* Native-style action buttons */
.tp__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 27px;
  padding: 0 11px;
  border: 0;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 0.92);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: default;
  transition:
    background-color 110ms var(--ease-standard),
    filter 110ms var(--ease-standard),
    scale 90ms var(--ease-standard);
}
.tp__btn--grow {
  flex: 1;
}
.tp__btn--pri {
  background: rgba(252, 211, 77, 0.18);
  color: #fde68a;
}
.tp__btn:hover:not(:disabled) {
  filter: brightness(1.22);
}
.tp__btn:active:not(:disabled) {
  scale: 0.97;
}
.tp__btn:disabled {
  opacity: 0.6;
}

/* Sleek native footer */
.tp__foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(5, 8, 22, 0.44);
}
.tp__fbtn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 27px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: rgba(255, 255, 255, 0.72);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: default;
  transition:
    background-color 110ms var(--ease-standard),
    color 110ms var(--ease-standard);
}
.tp__fbtn:hover {
  background: rgba(255, 255, 255, 0.09);
  color: rgba(255, 255, 255, 0.96);
}
.tp__fbtn:active {
  background: rgba(255, 255, 255, 0.14);
}
.tp__spacer {
  flex: 1;
}
.tp__icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 27px;
  height: 27px;
  flex: none;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: rgba(255, 255, 255, 0.62);
  cursor: default;
  transition:
    background-color 110ms var(--ease-standard),
    color 110ms var(--ease-standard);
}
.tp__icon-btn:hover {
  background: rgba(255, 255, 255, 0.09);
  color: rgba(255, 255, 255, 0.96);
}
.tp__icon-btn--danger:hover {
  background: rgba(248, 113, 113, 0.14);
  color: #fca5a5;
}

@media (prefers-reduced-motion: reduce) {
  .tp__panel,
  .tp[data-open] .tp__panel {
    transform: none;
    transition: opacity 100ms linear;
  }
  .tp__btn {
    transition: none;
  }
}
</style>
