import { invoke } from "@tauri-apps/api/core";
import { watchDebounced } from "@vueuse/core";
import { getCityCoordinates, getCityTimezone } from "@/constants/cities";
import {
  MAIN_PRAYER_KEYS_SET,
  PRAYER_ORDER,
  EXTENDED_PRAYER_ORDER,
} from "@/constants/prayers";
import { moonPhase as lunarPhase } from "@/utils/moon/lunar";
import { formatGregorianVerbose, formatMinutesLocal } from "@/utils/format";
import { formatHijriVerbose } from "@/utils/hijri";
import { getPlatform } from "@/utils/platform";
import {
  pad2,
  getSecondsOfDay,
  getUtcOffsetMinutes,
  formatUtcOffset,
} from "@/utils/time";
import type { PrayerTimingItem, TrayUpdatePayload } from "@/utils/types";

function createPrayerRuntime() {
  const prayer = usePrayerTimes();
  const { getNow, mockTimeOffsetMs } = useMockTime();
  const {
    timingsList,
    selectedMethodId,
    selectedCity,
    selectedCountry,
    locationMode,
    gpsLat,
    gpsLng,
    gpsCity,
    hijriDateVerbose,
    gregorianDateVerbose,
    nextPrayerLabel,
    countdownToNext,
    previousPrayerLabel,
    timeSincePrevious,
  } = prayer;

  // A place is chosen (city, or picked coordinates). False on first run.
  const hasLocation = computed(() =>
    locationMode.value === "gps"
      ? gpsLat.value != null && gpsLng.value != null
      : !!selectedCity.value && !!selectedCountry.value,
  );

  // Active coordinates for the Qibla compass: GPS position in GPS mode, otherwise
  // the selected city's coordinates from the curated list.
  const activeCoords = computed<{ lat: number; lng: number } | null>(() => {
    if (locationMode.value === "gps") {
      return gpsLat.value != null && gpsLng.value != null
        ? { lat: gpsLat.value, lng: gpsLng.value }
        : null;
    }
    if (selectedCity.value && selectedCountry.value) {
      return getCityCoordinates(selectedCountry.value, selectedCity.value) ?? null;
    }
    return null;
  });

  // City label for the "add to calendar" feed and the widget: the curated city
  // name, or the reverse-geocoded GPS label when available.
  const locationDisplayName = computed(() =>
    locationMode.value === "gps" ? gpsCity.value : selectedCity.value,
  );

  // Current time as 24h HH:MM for the orbit's "now" position (ticks each second,
  // changes each minute).
  const nowHHMM = computed(() => {
    void countdownToNext.value;
    const m = Math.floor(getSecondsOfDay(getNow()) / 60);
    return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
  });

  // Real moon phase for the current moment (mock-time aware), once a minute.
  const moonPhase = computed(() => {
    void nowHHMM.value;
    return lunarPhase(getNow());
  });

  // Times are requested in the device's timezone. When a curated city sits at a
  // different UTC offset, say so; a picked point has no known timezone → no note.
  const timezoneNote = computed<string | null>(() => {
    void prayer.todayDateKey.value; // offsets move with daylight saving
    if (locationMode.value === "gps") return null;
    const tz = getCityTimezone(selectedCountry.value, selectedCity.value);
    if (!tz) return null;
    const at = getNow();
    const place = getUtcOffsetMinutes(tz, at);
    const device = -at.getTimezoneOffset();
    if (place == null || place === device) return null;
    return `In your device's time (${formatUtcOffset(device)}), not ${selectedCity.value}'s (${formatUtcOffset(place)})`;
  });

  // Start notifications scheduler with custom settings
  const { startPrayerNotifications, send, settings: notificationSettings } =
    useNotifications({
      timingsList,
      getUpcomingDays: prayer.getUpcomingDays,
      dataVersion: prayer.cacheVersion,
    });

  // Update Android home screen widgets
  usePrayerService({
    timingsList,
    hijriDate: hijriDateVerbose,
    gregorianDate: gregorianDateVerbose,
    city: computed(() => locationDisplayName.value || null),
    countryCode: computed(() =>
      locationMode.value === "gps" ? null : selectedCountry.value || null,
    ),
    is24Hour: prayer.is24Hour,
    getNextDayPrayer: prayer.getNextDayFirstPrayer,
    getUpcomingDays: prayer.getUpcomingDays,
    formatDates: (date) => ({
      hijriDate: formatHijriVerbose(date) ?? undefined,
      gregorianDate: formatGregorianVerbose(date) ?? undefined,
    }),
    dataVersion: prayer.cacheVersion,
  });

  // Saved preferences are in: only after this do changes to them count as the
  // user's (the saved method loading must not trigger a second fetch).
  const prefsLoaded = shallowRef(false);

  onMounted(async () => {
    await prayer.loadPreferences();
    // Let the watchers woken by the loaded values run first.
    await nextTick();
    prefsLoaded.value = true;
    void prayer.refetchToday();
    void startPrayerNotifications();
  });

  watch(selectedMethodId, () => {
    if (!prefsLoaded.value) return;
    prayer.clearTimings();
    void prayer.refetchToday();
  });

  // The tray icon and popover exist on desktop only.
  if (getPlatform() === "desktop") {
    const TRAY_HORIZON_DAYS = 7;

    // Push a rolling multi-day prayer schedule to Rust, which drives the menu-bar
    // countdown title on its own background thread. That keeps the tray updating
    // on every minute boundary and across midnight even while the main window is
    // hidden and macOS throttles/suspends this WKWebView.
    watchDebounced(
      [timingsList, prayer.showAdditionalTimes, prayer.cacheVersion, mockTimeOffsetMs],
      async () => {
        try {
          const offsetMs = mockTimeOffsetMs.value;
          const todayList = (timingsList.value || []).filter(
            (t) => typeof t.minutes === "number",
          );
          if (!todayList.length) {
            await invoke("set_tray_schedule", { entries: [], offsetMs });
            return;
          }

          const order = prayer.showAdditionalTimes.value
            ? EXTENDED_PRAYER_ORDER
            : PRAYER_ORDER;
          const wanted = order.map(([key, label]) => ({ key, label }));
          let days = await prayer.getUpcomingDays(TRAY_HORIZON_DAYS, wanted).catch(() => []);

          if (!days.length) {
            const now = getNow();
            const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            days = [{
              dateKey: "",
              date: base,
              prayers: todayList.map((t) => ({
                key: t.key,
                label: t.label,
                minutes: t.minutes!,
              })),
            }];
          }

          const entries: Array<{ atMs: number; label: string }> = [];
          for (const day of days) {
            for (const p of day.prayers) {
              const at = new Date(day.date);
              at.setHours(0, 0, 0, 0);
              at.setMinutes(p.minutes, 0, 0);
              entries.push({ atMs: at.getTime(), label: p.label });
            }
          }
          await invoke("set_tray_schedule", { entries, offsetMs });
        } catch {
          // ignore invoke errors
        }
      },
      { debounce: 250, immediate: true },
    );

    // Tray full data update. Debounced, not throttled: a 30s throttle held back the
    // snapshot with the prayer times, leaving the tray on a bare moon for up to 30s.
    // `timingsList` only changes with the data or at a prayer boundary, so this
    // does not run every second.
    watchDebounced(
      [
        gregorianDateVerbose,
        hijriDateVerbose,
        timingsList,
        prayer.cacheVersion,
        prayer.is24Hour,
        () => locationMode.value === "gps" ? (gpsCity.value ?? "GPS") : selectedCity.value,
        () => locationMode.value === "gps" ? "" : selectedCountry.value,
        activeCoords,
        timezoneNote,
      ],
      async () => {
        try {
          const dateLineParts: string[] = [];
          if (hijriDateVerbose.value)
            dateLineParts.push(`Hijri: ${hijriDateVerbose.value}`);
          if (gregorianDateVerbose.value)
            dateLineParts.push(`Gregorian: ${gregorianDateVerbose.value}`);
          const dateLine = dateLineParts.join(" | ");

          const list = (timingsList.value || [])
            .filter(
              (t) =>
                typeof t.minutes === "number" && MAIN_PRAYER_KEYS_SET.has(t.key),
            )
            .sort((a, b) => a.minutes! - b.minutes!);
          // Times not loaded yet: wait for them rather than sending the tray an empty list.
          if (!list.length) return;

          // Include upcoming days so the popover can switch to each day's actual
          // prayer times across midnight even if the main window stays hidden.
          const upcomingDays: Record<string, PrayerTimingItem[]> = {};
          const cachedDays = await prayer.getUpcomingDays(TRAY_HORIZON_DAYS).catch(() => []);
          for (const day of cachedDays) {
            const items = day.prayers
              .filter((p) => MAIN_PRAYER_KEYS_SET.has(p.key))
              .sort((a, b) => a.minutes - b.minutes)
              .map((p) => ({
                key: p.key,
                label: p.label,
                minutes: p.minutes,
                time: formatMinutesLocal(p.minutes, prayer.is24Hour.value),
              }));
            if (items.length) upcomingDays[day.dateKey] = items;
          }

          // Rust keeps this snapshot and hands it to the tray popover on load, so the
          // popover never depends on having caught a one-off event.
          await invoke("set_tray_snapshot", { payload: {
            dateLine,
            hijriDate: hijriDateVerbose.value,
            gregorianDate: gregorianDateVerbose.value,
            nextPrayerLabel: nextPrayerLabel.value,
            countdown: countdownToNext.value,
            sincePrayerLabel: previousPrayerLabel.value ?? "",
            sinceTime: timeSincePrevious.value ?? "",
            timingsList: list,
            upcomingDays: Object.keys(upcomingDays).length ? upcomingDays : undefined,
            city:
              locationMode.value === "gps"
                ? (gpsCity.value ?? "GPS")
                : selectedCity.value,
            countryCode:
              locationMode.value === "gps" ? "" : selectedCountry.value,
            // The tray draws the Moon as seen from here.
            lat: activeCoords.value?.lat ?? null,
            lng: activeCoords.value?.lng ?? null,
            timezoneNote: timezoneNote.value,
          } satisfies TrayUpdatePayload });
        } catch {
          // ignore invoke errors
        }
      },
      { debounce: 250 },
    );
  }

  return {
    ...prayer,
    hasLocation,
    activeCoords,
    locationDisplayName,
    nowHHMM,
    moonPhase,
    timezoneNote,
    prefsLoaded,
    send,
    notificationSettings,
  };
}

let runtime: ReturnType<typeof createPrayerRuntime> | undefined;

/**
 * The main window's one prayer-times engine: today's times, the notification
 * schedule, the tray title/snapshot and the Android widget push.
 *
 * Created by app.vue's setup, so it runs on every route (Rooms, Privacy, a deep
 * link…) for as long as the app does, and nothing is cancelled when the home
 * page unmounts. Pages call this to read the same state.
 */
export function usePrayerRuntime() {
  return (runtime ??= createPrayerRuntime());
}
