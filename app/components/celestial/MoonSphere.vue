<template>
  <div class="relative shrink-0" :style="{ width: size + 'px', height: size + 'px' }">
    <!-- Flat SVG moon while the map loads (or if canvas/decoding fails) -->
    <div v-if="!ready" class="absolute inset-0 grid place-items-center">
      <CelestialMoonPhase
        :phase="phase"
        :size="fallbackSize"
        :halo="glow"
        :glow="glow"
        :craters="fallbackSize > 24"
        halo-color="#cdd6ff"
      />
    </div>
    <canvas
      ref="canvas"
      class="absolute inset-0 block transition-opacity duration-500"
      :class="ready ? 'opacity-100' : 'opacity-0'"
      :style="{ width: size + 'px', height: size + 'px' }"
      role="img"
      :aria-label="label"
    />
  </div>
</template>

<script lang="ts" setup>
import { moonView, moonGlow, type MoonMap, type MoonView } from "@/utils/moon/sphere";
import { renderStyle, STYLE_GLOW, type GreyChain, type MoonStyle } from "@/utils/moon/styles";
import { loadStyleMap } from "@/utils/moon/map";
import { moonStyle } from "@/utils/moonStyle";
import { createLatest } from "@/utils/async";

const props = withDefaults(
  defineProps<{
    /** Phase for the SVG fallback (0 = new, 0.5 = full). */
    phase: number;
    /** Observer position; null → north-up, geocentric (no place chosen yet). */
    lat?: number | null;
    lng?: number | null;
    /** Canvas size in CSS px (the glow needs room around the disc). */
    size?: number;
    /** Disc diameter as a fraction of `size`. */
    disc?: number;
    /** Soft halo under the disc. */
    glow?: boolean;
    /** Paint style; defaults to the user's "Moon style" preference. */
    variant?: MoonStyle | null;
  }>(),
  { lat: null, lng: null, size: 160, disc: 0.72, glow: true, variant: null },
);

const style = computed<MoonStyle>(() => props.variant ?? moonStyle.value);

const { getNow, getOffset } = useMockTime();

const canvas = ref<HTMLCanvasElement | null>(null);
const ready = ref(false);
const view = shallowRef<MoonView | null>(null);
// The fallback SVG draws its disc at 92% of its box: match the canvas disc.
const fallbackSize = computed(() => Math.round((props.size * props.disc) / 0.92));
const label = computed(() =>
  view.value ? `Moon, ${Math.round(view.value.fraction * 100)}% illuminated` : "Moon",
);

/** The map the current style paints from, and that style (a new style keeps the old picture until its map loads). */
let map: MoonMap | GreyChain | null = null;
let mapStyle: MoonStyle | null = null;
const mapLoads = createLatest();
let mapLoaded = false; // first load started (before mount the first load picks the style up)
let scratch: HTMLCanvasElement | null = null;
/** The pixel buffer, reused while the size holds; renderStyle clears it on every draw. */
let img: ImageData | null = null;
/** What is on the canvas now; a draw for the same key would paint the same picture. */
let drawnKey = "";
let disposed = false;

/**
 * As seen from the chosen place (zenith up) at every altitude, so it turns with the real sky
 * behind it and never jumps at moonrise or moonset; north-up without a place.
 */
function currentView(now: Date): MoonView {
  const { lat, lng } = props;
  if (lat == null || lng == null) return moonView(now, 0, 0, { orientation: "north" });
  return moonView(now, lat, lng);
}

function draw(): void {
  const cv = canvas.value;
  if (!cv || !map || disposed) return;
  const t0 = performance.now();
  const now = getNow();
  // The Moon moves in whole minutes (like the sky behind it); the same minute, place, style and size is the same picture.
  const minute = Math.floor(now.getTime() / 60_000);
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(props.size * dpr));
  const key = `${minute}|${props.lat}|${props.lng}|${mapStyle}|${W}|${props.disc}|${props.glow}`;
  if (key === drawnKey && ready.value) return;
  const v = currentView(new Date(minute * 60_000));
  const ctx = cv.getContext("2d");
  scratch ??= document.createElement("canvas");
  const sctx = scratch.getContext("2d");
  if (!ctx || !sctx) throw new Error("2d canvas unavailable");
  // Check both sides: a new canvas is 300×150, so a 300 px Moon would keep a 150 px height.
  if (cv.width !== W || cv.height !== W) cv.width = cv.height = W;
  if (scratch.width !== W || scratch.height !== W) scratch.width = scratch.height = W;

  const params = { subLon: v.libLon, subLat: v.libLat, poleAngle: v.poleAngle, phaseAngle: v.phaseAngle, limbAngle: v.limbAngle, disc: props.disc };
  if (!img || img.width !== W) img = sctx.createImageData(W, W);
  const st = mapStyle!;
  renderStyle(st, img, map, params);
  sctx.putImageData(img, 0, 0);

  ctx.clearRect(0, 0, W, W);
  if (props.glow) {
    const gl = moonGlow(W, props.disc, v.phaseAngle, v.limbAngle, STYLE_GLOW[st]);
    const g = ctx.createRadialGradient(gl.cx, gl.cy, gl.r0, gl.cx, gl.cy, gl.r1);
    for (const [o, c] of gl.stops) g.addColorStop(o, c);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, W);
  }
  ctx.drawImage(scratch, 0, 0);
  view.value = v;
  ready.value = true;
  drawnKey = key;
  if (import.meta.dev) console.debug(`[moon] ${st} ${W}×${W}px ${(performance.now() - t0).toFixed(1)} ms`);
}

function safeDraw(): void {
  try {
    draw();
  } catch (err) {
    ready.value = false; // keep the SVG
    drawnKey = "";
    console.warn("[moon] render failed", err);
  }
}

// Redraw at the top of every minute, in step with the real sky behind it (RealSky), and
// whenever the page becomes visible again (timers are throttled while hidden).
let timer: ReturnType<typeof setTimeout> | null = null;
function scheduleRedraw(): void {
  timer = setTimeout(() => {
    if (!document.hidden) safeDraw();
    scheduleRedraw();
  }, 60_000 - (getNow().getTime() % 60_000) + 20);
}
let lastDpr = 0;
const onVisible = () => {
  if (!document.hidden) safeDraw();
};
const onResize = () => {
  if ((window.devicePixelRatio || 1) !== lastDpr) {
    lastDpr = window.devicePixelRatio || 1;
    safeDraw();
  }
};

/** Loads the map the current style needs (shared, decoded once per page), then draws. */
function loadAndDraw(): void {
  const want = style.value, token = mapLoads.next();
  mapLoaded = true;
  loadStyleMap(want)
    .then((m) => {
      if (disposed || !mapLoads.isCurrent(token)) return;
      map = m;
      mapStyle = want;
      safeDraw();
    })
    // Keeps what is shown: the flat SVG moon, or the previous style.
    .catch((err) => console.warn(`[moon] map for "${want}" unavailable`, err));
}

onMounted(() => {
  lastDpr = window.devicePixelRatio || 1;
  // Load after the first paint so the SVG shows at once (the tray popover paints fast).
  requestAnimationFrame(() => setTimeout(loadAndDraw, 0));
  scheduleRedraw();
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("resize", onResize);
});

onBeforeUnmount(() => {
  disposed = true;
  if (timer) clearTimeout(timer);
  document.removeEventListener("visibilitychange", onVisible);
  window.removeEventListener("resize", onResize);
});

// Redraw for a new place, size, or a debug time jump.
watch(() => [props.lat, props.lng, props.size, props.disc, props.glow, getOffset()], safeDraw);
// …and for a new style (all instances follow the shared preference at once).
watch(style, () => {
  if (mapLoaded) loadAndDraw(); // before mount the first load picks the style up
});
</script>
