import type {
  AlbumCluster,
  DayBucket,
  MapCluster,
  PersonCluster,
  PhotoInfo,
  PhotoItem,
  PlaceCluster,
  SessionState,
  TagCluster,
  TimelineFilter,
} from "../types";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      msg = body.error || body.message || msg;
    } catch {
      // ignore non-json
    }
    throw new ApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

/* ---------------- Auth ---------------- */

export function fetchSession(): Promise<SessionState> {
  return fetchJson<SessionState>("/api/auth/session");
}

export function login(username: string, password: string): Promise<SessionState> {
  return fetchJson<SessionState>("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
}

export function logout(): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
}

/* ---------------- Media URLs (Read-Only Proxy) ---------------- */

export function thumbUrl(fileid: number, etag?: string | null, size = 480, crop = false): string {
  const qs = new URLSearchParams({
    x: String(size),
    y: String(size),
    a: crop ? "0" : "1",
  });
  if (crop) qs.set("mode", "cover");
  if (etag) qs.set("c", etag);
  return `/api/nc/apps/memories/api/image/preview/${fileid}?${qs.toString()}`;
}

export function highResUrl(fileid: number, etag?: string | null): string {
  const qs = new URLSearchParams({ x: "2048", y: "2048", a: "1" });
  if (etag) qs.set("c", etag);
  return `/api/nc/apps/memories/api/image/preview/${fileid}?${qs.toString()}`;
}

export function streamUrl(fileid: number): string {
  return `/api/nc/apps/memories/api/stream/${fileid}`;
}

export function livePhotoUrl(fileid: number): string {
  return `/api/nc/apps/memories/api/video/livephoto/${fileid}`;
}

export function clusterPreviewUrl(
  backend: "albums" | "places" | "recognize" | "tags",
  name: string,
  etag?: string | null,
): string {
  const qs = new URLSearchParams({ name });
  if (etag) qs.set("c", etag);
  return `/api/nc/apps/memories/api/clusters/${backend}/preview?${qs.toString()}`;
}

/* ---------------- Memories Read-Only Queries ---------------- */

function buildFilterParams(filter?: TimelineFilter): URLSearchParams {
  const qs = new URLSearchParams();
  if (!filter) return qs;
  if (filter.fav) qs.set("fav", "1");
  if (filter.vid) qs.set("vid", "1");
  if (filter.albums) qs.set("albums", filter.albums);
  if (filter.places) qs.set("places", filter.places);
  if (filter.tags) qs.set("tags", filter.tags);
  if (filter.recognize) qs.set("recognize", filter.recognize);
  if (filter.mapbounds) qs.set("mapbounds", filter.mapbounds);
  return qs;
}

export function fetchDays(filter?: TimelineFilter, signal?: AbortSignal): Promise<DayBucket[]> {
  const qs = buildFilterParams(filter);
  const query = qs.toString();
  return fetchJson<DayBucket[]>(
    `/api/nc/apps/memories/api/days${query ? `?${query}` : ""}`,
    { signal },
  );
}

export function fetchPhotosForDays(
  dayIds: number[],
  filter?: TimelineFilter,
  signal?: AbortSignal,
): Promise<PhotoItem[]> {
  if (dayIds.length === 0) return Promise.resolve([]);
  const qs = buildFilterParams(filter);
  const query = qs.toString();
  const ids = dayIds.join(",");
  return fetchJson<PhotoItem[]>(
    `/api/nc/apps/memories/api/days/${ids}${query ? `?${query}` : ""}`,
    { signal },
  );
}

export function fetchPhotoInfo(fileid: number, signal?: AbortSignal): Promise<PhotoInfo> {
  return fetchJson<PhotoInfo>(
    `/api/nc/apps/memories/api/image/info/${fileid}?tags=1&clusters=places,albums,recognize`,
    { signal },
  );
}

export function fetchAlbums(signal?: AbortSignal): Promise<AlbumCluster[]> {
  return fetchJson<AlbumCluster[]>("/api/nc/apps/memories/api/clusters/albums", { signal });
}

export function fetchPlaces(signal?: AbortSignal): Promise<PlaceCluster[]> {
  return fetchJson<PlaceCluster[]>("/api/nc/apps/memories/api/clusters/places", { signal });
}

export function fetchPeople(signal?: AbortSignal): Promise<PersonCluster[]> {
  return fetchJson<PersonCluster[]>("/api/nc/apps/memories/api/clusters/recognize", { signal });
}

export function fetchTags(signal?: AbortSignal): Promise<TagCluster[]> {
  return fetchJson<TagCluster[]>("/api/nc/apps/memories/api/clusters/tags", { signal });
}

export function fetchMapInit(signal?: AbortSignal): Promise<{ pos: { lat: number; lon: number } | null }> {
  return fetchJson<{ pos: { lat: number; lon: number } | null }>(
    "/api/nc/apps/memories/api/map/init",
    { signal },
  );
}

export function fetchMapClusters(
  wgsBounds: string,
  zoom: number,
  signal?: AbortSignal,
): Promise<MapCluster[]> {
  const qs = new URLSearchParams({
    bounds: wgsBounds,
    zoom: String(Math.round(zoom)),
  });
  return fetchJson<MapCluster[]>(`/api/nc/apps/memories/api/map/clusters?${qs.toString()}`, {
    signal,
  });
}
