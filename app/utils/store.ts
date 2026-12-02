import { load as loadTauriStore } from "@tauri-apps/plugin-store";
import type { TauriStore } from "@/utils/types";
import { isNative } from "@/utils/platform";

/** A JSON value as `get` hands it out: objects are copied, so callers cannot edit the cache by accident. */
const detach = <T>(v: T): T => (typeof v === "object" && v !== null ? structuredClone(v) : v);

export function createWebFallbackStore(localKey = "settings.bin"): TauriStore {
  const storageKey = `localStore:${localKey}`;
  // The parsed blob, read from localStorage once; every write updates it and the stored string together.
  let cache: Record<string, unknown> | null = null;
  function readAll(): Record<string, unknown> {
    if (cache) return cache;
    cache = {};
    if (typeof window === "undefined") return cache;
    try {
      const raw = window.localStorage.getItem(storageKey);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) cache = parsed as Record<string, unknown>;
    } catch (e) {
      console.warn("[store] Failed to read localStorage:", e);
    }
    return cache;
  }
  function writeAll(obj: Record<string, unknown>): void {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(obj));
    } catch (e) {
      console.warn("[store] Failed to write localStorage:", e);
    }
  }
  // Another tab changed (or cleared) the blob: read it again next time.
  if (typeof window !== "undefined") {
    window.addEventListener("storage", (e) => {
      if (e.key === storageKey || e.key === null) cache = null;
    });
  }
  return {
    async get<T>(key: string): Promise<T | undefined> {
      return detach(readAll()[key]) as T | undefined;
    },
    async set(key: string, value: unknown): Promise<void> {
      const all = readAll();
      // Stored as JSON, so keep exactly what JSON keeps (this also unwraps reactive proxies).
      const json = JSON.stringify(value);
      if (json === undefined) delete all[key];
      else all[key] = JSON.parse(json);
      writeAll(all);
    },
    async save() {
      // no-op since we persist on set
    },
    async clear() {
      cache = {};
      if (typeof window !== "undefined") window.localStorage.removeItem(storageKey);
    },
    async keys() {
      return Object.keys(readAll());
    },
    async delete(key: string) {
      const all = readAll();
      if (!(key in all)) return false;
      delete all[key];
      writeAll(all);
      return true;
    },
  } as TauriStore;
}

// --- Store loading helper with retry-on-failure ---

function loadStore(filename: string): () => Promise<TauriStore> {
  let promise: Promise<TauriStore> | null = null;
  return () => {
    if (!promise) {
      if (!isNative()) {
        promise = Promise.resolve(createWebFallbackStore(filename));
      } else {
        promise = loadTauriStore(filename, {
          autoSave: true,
          defaults: {},
        }).catch((err) => {
          // Nullify so next call retries Tauri, then falls back to web
          promise = null;
          console.warn(`[store] Failed to load Tauri store "${filename}", falling back to web:`, err);
          return createWebFallbackStore(filename);
        });
      }
    }
    return promise;
  };
}

// --- Two separate stores ---

export const getSettingsStore = loadStore("settings.bin");
export const getCacheStore = loadStore("cache.bin");

// --- Cache store key helper (used by prayer/usePrayerCache.ts) ---

export const CACHE_KEY_PREFIX = "prayerCache:";

export function cacheStoreKey(optionsKey: string): string {
  return `${CACHE_KEY_PREFIX}${optionsKey}`;
}
