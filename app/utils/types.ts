export interface PrayerTimingItem {
  key: string;
  label: string;
  time: string;
  minutes?: number;
  isPast?: boolean;
  isNext?: boolean;
  altTime?: string;
  description?: string;
  isAdditional?: boolean; // True for Ishraq, Duha, Tahajjud, etc.
}

export type CacheMap = Record<string, CachedDay>; // key: YYYY-MM-DD

/**
 * Payload for the tray popover snapshot (main window → Rust → tray window).
 * Menu-bar title updates are driven natively in Rust from `set_tray_schedule`.
 */
export interface TrayUpdatePayload {
  title?: string | null;
  moonPhase?: number;
  now?: string; // current time as "HH:MM" (24h, mock-aware) for the orbit's now-dot
  dateLine?: string;
  hijriDate?: string | null;
  gregorianDate?: string | null;
  nextPrayerLabel?: string | null;
  countdown?: string | null;
  sincePrayerLabel?: string;
  sinceTime?: string;
  city?: string;
  countryCode?: string;
  /** The chosen place's coordinates (null: none yet), so the tray draws the Moon as seen from there. */
  lat?: number | null;
  lng?: number | null;
  /** Set when the place's UTC offset differs from this device's (times are in device time). */
  timezoneNote?: string | null;
  timingsList?: PrayerTimingItem[];
  /** Per-day main prayers keyed by YYYY-MM-DD so the popover rolls over at midnight while hidden. */
  upcomingDays?: Record<string, PrayerTimingItem[]>;
}

export type TauriStore = {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  clear: () => Promise<void>;
  save?: () => Promise<void>;
  keys?: () => Promise<string[]>;
  delete?: (key: string) => Promise<boolean>;
};

export type CachedDay = {
  timings: Record<string, string>;
  dateReadable: string;
  timezone: string;
  methodName: string | null;
  savedAt: number;
};
