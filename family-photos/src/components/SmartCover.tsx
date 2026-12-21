import { useEffect, useState } from "react";
import { Image as ImageIcon, MapPin, Tag, Users } from "lucide-react";
import {
  clusterPreviewUrl,
  fetchDays,
  fetchPhotosForDays,
  thumbUrl,
} from "../lib/api";
import type { TimelineFilter } from "../types";

type CoverBackend = "albums" | "places" | "recognize" | "tags";

interface CachedCover {
  fileid: number;
  etag: string;
}

const STORAGE_KEY = "fp-resolved-covers-v1";
const memoryCache = new Map<string, CachedCover | "none">();
const inFlight = new Map<string, Promise<CachedCover | null>>();

// Hydrate cache from localStorage so place covers render instantly on revisit
try {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (raw) {
    const parsed = JSON.parse(raw) as Record<string, CachedCover>;
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v.fileid === "number") memoryCache.set(k, v);
    }
  }
} catch {
  // ignore
}

function persistCache() {
  try {
    const obj: Record<string, CachedCover> = {};
    let count = 0;
    for (const [k, v] of memoryCache.entries()) {
      if (v !== "none") {
        obj[k] = v;
        count += 1;
        if (count >= 300) break;
      }
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore
  }
}

export function clearSmartCoverCache(backend: CoverBackend, clusterKey: string): void {
  const cacheId = `${backend}:${clusterKey}`;
  memoryCache.delete(cacheId);
  persistCache();
}

/**
 * Resolve a guaranteed non-video photo cover for a cluster whose default cover
 * is missing or fails (e.g. Nextcloud without ffmpeg picking an .mp4 cover).
 */
async function resolvePhotoCover(
  cacheKey: string,
  filter: TimelineFilter,
): Promise<CachedCover | null> {
  const cached = memoryCache.get(cacheKey);
  if (cached === "none") return null;
  if (cached) return cached;

  const existing = inFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<CachedCover | null> => {
    try {
      const days = await fetchDays(filter);
      if (!days.length) {
        memoryCache.set(cacheKey, "none");
        return null;
      }

      // Check preloaded day.detail first (0 extra requests!)
      for (const d of days) {
        if (Array.isArray(d.detail)) {
          const stillPhoto = d.detail.find((item) => !item.isvideo);
          if (stillPhoto) {
            const found: CachedCover = { fileid: stillPhoto.fileid, etag: stillPhoto.etag };
            memoryCache.set(cacheKey, found);
            persistCache();
            return found;
          }
        }
      }

      // Inspect up to 15 days in batches of 5 to find the first still photo (!isvideo)
      for (let i = 0; i < Math.min(days.length, 15); i += 5) {
        const batch = days.slice(i, i + 5).map((d) => d.dayid);
        const items = await fetchPhotosForDays(batch, filter);
        const stillPhoto = items.find((item) => !item.isvideo);
        if (stillPhoto) {
          const found: CachedCover = {
            fileid: stillPhoto.fileid,
            etag: stillPhoto.etag,
          };
          memoryCache.set(cacheKey, found);
          persistCache();
          return found;
        }
      }
      memoryCache.set(cacheKey, "none");
      return null;
    } catch {
      return null;
    } finally {
      inFlight.delete(cacheKey);
    }
  })();

  inFlight.set(cacheKey, task);
  return task;
}

interface SmartCoverProps {
  backend: CoverBackend;
  /** Unique cluster key for caching & fallback cluster preview API */
  clusterKey: string;
  /** Known cover fileid (or face detection id for recognize) from Memories clusters API */
  coverId?: number | null;
  coverEtag?: string | null;
  /** Optional version counter to force-refresh after manual cover update */
  cacheBust?: number;
  /** Filter used to find a non-video fallback photo if primary cover fails/missing */
  fallbackFilter: TimelineFilter;
  alt: string;
  size?: number;
}

export function SmartCover({
  backend,
  clusterKey,
  coverId,
  coverEtag,
  cacheBust,
  fallbackFilter,
  alt,
  size = 256,
}: SmartCoverProps) {
  const cacheId = `${backend}:${clusterKey}`;
  const cached = memoryCache.get(cacheId);

  const primarySrc =
    backend === "recognize"
      ? clusterPreviewUrl("recognize", clusterKey, coverEtag, coverId, cacheBust)
      : coverId
        ? thumbUrl(coverId, coverEtag, size, true)
        : cached && cached !== "none"
          ? thumbUrl(cached.fileid, cached.etag, size, true)
          : null;

  const [src, setSrc] = useState<string | null>(primarySrc);
  const [stage, setStage] = useState<"primary" | "resolving" | "fallback" | "empty">(
    primarySrc ? "primary" : "resolving",
  );

  // Sync if props change
  useEffect(() => {
    if (primarySrc) {
      setSrc(primarySrc);
      setStage("primary");
    } else {
      setSrc(null);
      setStage("resolving");
    }
  }, [primarySrc]);

  // Whenever cover is missing or failed, resolve a real non-video photo cover
  useEffect(() => {
    if (stage !== "resolving") return;
    let alive = true;
    void resolvePhotoCover(cacheId, fallbackFilter).then((resolved) => {
      if (!alive) return;
      if (resolved) {
        setSrc(thumbUrl(resolved.fileid, resolved.etag, size, true));
        setStage("fallback");
      } else {
        setSrc(null);
        setStage("empty");
      }
    });
    return () => {
      alive = false;
    };
  }, [stage, cacheId, size]);

  if (stage === "empty" || (!src && stage !== "resolving")) {
    const Icon =
      backend === "places"
        ? MapPin
        : backend === "recognize"
          ? Users
          : backend === "tags"
            ? Tag
            : ImageIcon;
    return (
      <div className="cover-fallback" aria-label={alt}>
        <Icon size={24} />
      </div>
    );
  }

  if (!src) {
    return <div className="skeleton-box" style={{ width: "100%", height: "100%", borderRadius: 0 }} />;
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (stage === "primary") {
          setStage("resolving");
        } else {
          setStage("empty");
        }
      }}
    />
  );
}
