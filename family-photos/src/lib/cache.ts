import type { DayBucket, PersonCluster, SystemTagItem, TagCluster } from "../types";

const DAYS_SESSION_KEY_PREFIX = "fp-days-cache-v1:";
const TAG_DEDUP_CACHE_KEY = "fp-tag-dedup-covers-v1";
const SMART_COVER_STORAGE_KEY = "fp-resolved-covers-v1";

interface TimedEntry<T> {
  data: T;
  ts: number;
}

const daysMemoryCache = new Map<string, TimedEntry<DayBucket[]>>();
let tagsMemoryCache: TimedEntry<TagCluster[]> | null = null;
let peopleMemoryCache: TimedEntry<PersonCluster[]> | null = null;
let allSystemTagsCache: TimedEntry<SystemTagItem[]> | null = null;

/** Cache-buster versions per cluster key (`recognize:admin/1` or `tags:美食`) */
const coverVersions = new Map<string, number>();

export function getCachedDays(filterKey: string): DayBucket[] | null {
  const mem = daysMemoryCache.get(filterKey);
  if (mem) return mem.data;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(DAYS_SESSION_KEY_PREFIX + filterKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TimedEntry<DayBucket[]>;
    if (Array.isArray(parsed?.data)) {
      daysMemoryCache.set(filterKey, parsed);
      return parsed.data;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function setCachedDays(filterKey: string, days: DayBucket[]): void {
  const entry: TimedEntry<DayBucket[]> = { data: days, ts: Date.now() };
  daysMemoryCache.set(filterKey, entry);
  if (typeof window === "undefined") return;
  try {
    // Keep sessionStorage compact: persist only default / top-level filters
    if (filterKey === "{}" || filterKey === '{"fav":true}' || filterKey === '{"vid":true}') {
      window.sessionStorage.setItem(DAYS_SESSION_KEY_PREFIX + filterKey, JSON.stringify(entry));
    }
  } catch {
    // ignore quota errors
  }
}

export function invalidateDaysCache(onlyTagged = false): void {
  if (!onlyTagged) {
    daysMemoryCache.clear();
    return;
  }
  for (const key of daysMemoryCache.keys()) {
    if (key.includes('"tags"')) {
      daysMemoryCache.delete(key);
    }
  }
}

export function getCachedTags(): TagCluster[] | null {
  return tagsMemoryCache?.data ?? null;
}

export function setCachedTags(tags: TagCluster[]): void {
  tagsMemoryCache = { data: tags, ts: Date.now() };
}

export function invalidateTagsCache(): void {
  tagsMemoryCache = null;
  allSystemTagsCache = null;
  invalidateDaysCache(true);
}

export function getCachedPeople(): PersonCluster[] | null {
  return peopleMemoryCache?.data ?? null;
}

export function setCachedPeople(people: PersonCluster[]): void {
  peopleMemoryCache = { data: people, ts: Date.now() };
}

export function invalidatePeopleCache(): void {
  peopleMemoryCache = null;
}

export function getCachedAllSystemTags(): SystemTagItem[] | null {
  if (!allSystemTagsCache) return null;
  if (Date.now() - allSystemTagsCache.ts > 60_000) return null;
  return allSystemTagsCache.data;
}

export function setCachedAllSystemTags(tags: SystemTagItem[]): void {
  allSystemTagsCache = { data: tags, ts: Date.now() };
}

export function getCoverVersion(backend: "recognize" | "tags", clusterKey: string): number {
  return coverVersions.get(`${backend}:${clusterKey}`) ?? 0;
}

export function notifyCoverChanged(
  backend: "recognize" | "tags",
  clusterKey: string,
  newFileId?: number,
  newEtag?: string | null,
): void {
  const fullKey = `${backend}:${clusterKey}`;
  coverVersions.set(fullKey, Date.now());

  if (backend === "recognize") {
    peopleMemoryCache = null;
  } else {
    tagsMemoryCache = null;
  }

  // Clear stale localStorage dedup / smart cover fallback entries for this cluster
  if (typeof window !== "undefined") {
    try {
      const smartRaw = window.localStorage.getItem(SMART_COVER_STORAGE_KEY);
      if (smartRaw) {
        const parsed = JSON.parse(smartRaw) as Record<string, unknown>;
        if (parsed && fullKey in parsed) {
          delete parsed[fullKey];
          window.localStorage.setItem(SMART_COVER_STORAGE_KEY, JSON.stringify(parsed));
        }
      }
    } catch {
      // ignore
    }

    if (backend === "tags") {
      try {
        const dedupRaw = window.localStorage.getItem(TAG_DEDUP_CACHE_KEY);
        if (dedupRaw) {
          const parsed = JSON.parse(dedupRaw) as Record<string, { fileid: number; etag: string | null }>;
          if (parsed && typeof parsed === "object") {
            if (newFileId) {
              parsed[clusterKey] = { fileid: newFileId, etag: newEtag ?? null };
            } else {
              delete parsed[clusterKey];
            }
            window.localStorage.setItem(TAG_DEDUP_CACHE_KEY, JSON.stringify(parsed));
          }
        }
      } catch {
        // ignore
      }
    }
  }
}

export function clearAllClientCaches(): void {
  daysMemoryCache.clear();
  tagsMemoryCache = null;
  peopleMemoryCache = null;
  allSystemTagsCache = null;
  coverVersions.clear();
  if (typeof window !== "undefined") {
    try {
      for (const key of Object.keys(window.sessionStorage)) {
        if (key.startsWith(DAYS_SESSION_KEY_PREFIX)) {
          window.sessionStorage.removeItem(key);
        }
      }
    } catch {
      // ignore
    }
  }
}
