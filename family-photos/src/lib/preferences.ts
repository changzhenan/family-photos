import type { PinnedCollectionItem } from "../types";

const PINNED_KEY = "family-photos-pinned-v1";
const HIDE_CLUTTER_KEY = "family-photos-hide-clutter-v1";
const HIDDEN_PIN_HASH_KEY = "family-photos-hidden-pin-v1";
const HIDDEN_UNLOCK_SESSION_KEY = "family-photos-hidden-unlocked-v1";

export const DEFAULT_PINNED_COLLECTIONS: PinnedCollectionItem[] = [
  { id: "util-fav", kind: "utility", key: "fav", label: "个人收藏", subtitle: "红心精选" },
  { id: "util-vid", kind: "utility", key: "vid", label: "视频", subtitle: "全部录像" },
  { id: "util-dup", kind: "utility", key: "duplicates", label: "重复项目", subtitle: "查重与连拍" },
  { id: "util-docs", kind: "utility", key: "docs", label: "重要证件", subtitle: "证件与票据" },
];

export function loadPinnedCollections(): PinnedCollectionItem[] {
  if (typeof window === "undefined") return DEFAULT_PINNED_COLLECTIONS;
  try {
    const raw = window.localStorage.getItem(PINNED_KEY);
    if (!raw) return DEFAULT_PINNED_COLLECTIONS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (x) => x && typeof x.id === "string" && typeof x.label === "string" && typeof x.kind === "string",
      );
    }
  } catch {
    // ignore
  }
  return DEFAULT_PINNED_COLLECTIONS;
}

export function savePinnedCollections(items: PinnedCollectionItem[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PINNED_KEY, JSON.stringify(items));
  } catch {
    // ignore
  }
}

export function loadHideClutter(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(HIDE_CLUTTER_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveHideClutter(hide: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HIDE_CLUTTER_KEY, hide ? "1" : "0");
  } catch {
    // ignore
  }
}

function hashPinSync(pin: string): string {
  // Deterministic lightweight hash for local client-side PIN lock (not a server credential)
  let h1 = 0xdeadbeef ^ pin.length;
  let h2 = 0x41c6ce57 ^ pin.length;
  const salted = `fp-hidden-v1:${pin}`;
  for (let i = 0; i < salted.length; i++) {
    const ch = salted.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
}

export function hasHiddenPin(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Boolean(window.localStorage.getItem(HIDDEN_PIN_HASH_KEY));
  } catch {
    return false;
  }
}

export function setHiddenPin(pin: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HIDDEN_PIN_HASH_KEY, hashPinSync(pin));
    window.sessionStorage.setItem(HIDDEN_UNLOCK_SESSION_KEY, "1");
  } catch {
    // ignore
  }
}

export function clearHiddenPin(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(HIDDEN_PIN_HASH_KEY);
    window.sessionStorage.removeItem(HIDDEN_UNLOCK_SESSION_KEY);
  } catch {
    // ignore
  }
}

export function verifyHiddenPin(pin: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    const saved = window.localStorage.getItem(HIDDEN_PIN_HASH_KEY);
    if (!saved) return true;
    const ok = saved === hashPinSync(pin);
    if (ok) window.sessionStorage.setItem(HIDDEN_UNLOCK_SESSION_KEY, "1");
    return ok;
  } catch {
    return false;
  }
}

export function isHiddenUnlocked(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (!hasHiddenPin()) return true;
    return window.sessionStorage.getItem(HIDDEN_UNLOCK_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

export function lockHiddenAlbum(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(HIDDEN_UNLOCK_SESSION_KEY);
  } catch {
    // ignore
  }
}
