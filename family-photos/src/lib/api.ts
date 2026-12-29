import type {
  AlbumCluster,
  BatchTagInspectResult,
  BatchTagUpdateResult,
  BootstrapResponse,
  DayBucket,
  DuplicateGroup,
  DuplicatesStatus,
  ExcludedIdsResponse,
  MapCluster,
  OcrSearchResponse,
  OcrStatus,
  SemanticSearchResponse,
  SemanticStatus,
  PersonCluster,
  PhotoInfo,
  PhotoItem,
  PhotoPersonRef,
  PhotoTag,
  PlaceCluster,
  PlaceInsight,
  SessionState,
  ShareLinkItem,
  ShareLinkResult,
  SystemTagItem,
  TagCluster,
  TimelineFilter,
  TrashPhotoItem,
  TripInsight,
} from "../types";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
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
    if (res.status === 401 && !url.startsWith("/api/auth/")) {
      unauthorizedHandler?.();
    }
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

/* ---------------- Auth & Bootstrap ---------------- */

export function fetchSession(): Promise<SessionState> {
  return fetchJson<SessionState>("/api/auth/session");
}

export function fetchBootstrap(
  filter?: TimelineFilter,
  includeDays = true,
  signal?: AbortSignal,
): Promise<BootstrapResponse> {
  const qs = buildFilterParams(filter);
  if (!includeDays) qs.set("days", "0");
  const query = qs.toString();
  return fetchJson<BootstrapResponse>(`/api/bootstrap${query ? `?${query}` : ""}`, { signal });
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

/* ---------------- Media URLs ---------------- */

export function thumbUrl(fileid: number, etag?: string | null, size = 256, crop = false): string {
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
  cover?: number | null,
  cacheBust?: number,
): string {
  const qs = new URLSearchParams({ name });
  if (cover) qs.set("cover", String(cover));
  if (etag) qs.set("c", etag);
  if (cacheBust) qs.set("v", String(cacheBust));
  return `/api/nc/apps/memories/api/clusters/${backend}/preview?${qs.toString()}`;
}

/* ---------------- Memories Queries ---------------- */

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

interface RawPhotoInfoResponse extends Omit<PhotoInfo, "tags" | "recognize" | "albums"> {
  tags?: Record<string, string> | PhotoTag[] | null;
  clusters?: {
    albums?: Array<{ album_id: number; name: string; cluster_id: string }>;
    recognize?: Array<{ id: number; user_id: string; name: string }>;
  };
  albums?: Array<{ album_id: number; name: string; cluster_id: string }>;
  recognize?: PhotoPersonRef[];
}

function normalizePhotoTags(raw: RawPhotoInfoResponse["tags"]): PhotoTag[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .filter((t) => t && typeof t.id === "number" && typeof t.name === "string")
      .map((t) => ({ id: t.id, name: t.name }));
  }
  if (typeof raw === "object") {
    return Object.entries(raw)
      .map(([idStr, name]) => ({ id: Number(idStr), name: String(name) }))
      .filter((t) => Number.isInteger(t.id) && t.id > 0 && t.name.length > 0)
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }
  return [];
}

export async function fetchPhotoInfo(fileid: number, signal?: AbortSignal): Promise<PhotoInfo> {
  // Note: Memories PlacesBackend does not implement fileid filter; address & address_short are returned directly.
  const raw = await fetchJson<RawPhotoInfoResponse>(
    `/api/nc/apps/memories/api/image/info/${fileid}?tags=1&clusters=albums,recognize`,
    { signal },
  );
  return {
    ...raw,
    tags: normalizePhotoTags(raw.tags),
    albums: raw.clusters?.albums ?? raw.albums ?? [],
    recognize: raw.clusters?.recognize ?? raw.recognize ?? [],
  };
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

/* ---------------- OCR Text Search ---------------- */

export function fetchOcrStatus(signal?: AbortSignal): Promise<OcrStatus> {
  return fetchJson<OcrStatus>("/api/ocr/status", { signal });
}

export function searchOcr(
  query: string,
  signal?: AbortSignal,
  limit = 120,
): Promise<OcrSearchResponse> {
  const qs = new URLSearchParams({ q: query, limit: String(limit) });
  return fetchJson<OcrSearchResponse>(`/api/ocr/search?${qs.toString()}`, { signal });
}

/* ---------------- Semantic Visual Search ---------------- */

export function fetchSemanticStatus(signal?: AbortSignal): Promise<SemanticStatus> {
  return fetchJson<SemanticStatus>("/api/semantic/status", { signal });
}

export function searchSemantic(
  query: string,
  signal?: AbortSignal,
  limit = 60,
): Promise<SemanticSearchResponse> {
  const qs = new URLSearchParams({ q: query, limit: String(limit) });
  return fetchJson<SemanticSearchResponse>(`/api/semantic/search?${qs.toString()}`, { signal });
}

/* ---------------- Tag, Cover & Photo Management APIs ---------------- */

export function fetchAllSystemTags(signal?: AbortSignal): Promise<SystemTagItem[]> {
  return fetchJson<SystemTagItem[]>("/api/manage/tags/all", { signal });
}

export function createSystemTag(
  name: string,
): Promise<{ id: number; name: string; existed: boolean }> {
  return fetchJson<{ id: number; name: string; existed: boolean }>("/api/manage/tags", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

export function renameSystemTag(
  id: number,
  name: string,
): Promise<{ ok: boolean; id: number; name: string }> {
  return fetchJson<{ ok: boolean; id: number; name: string }>(`/api/manage/tags/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

export function deleteSystemTag(id: number): Promise<{ ok: boolean; id: number }> {
  return fetchJson<{ ok: boolean; id: number }>(`/api/manage/tags/${id}`, {
    method: "DELETE",
  });
}

export function updatePhotoTags(
  fileid: number,
  payload: { add?: number[]; remove?: number[] },
): Promise<{ ok: boolean; fileid: number }> {
  return fetchJson<{ ok: boolean; fileid: number }>(`/api/manage/photos/${fileid}/tags`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function batchUpdatePhotoTags(
  fileids: number[],
  payload: { add?: number[]; remove?: number[] },
): Promise<BatchTagUpdateResult> {
  return fetchJson<BatchTagUpdateResult>("/api/manage/photos/tags/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileids, ...payload }),
  });
}

export function inspectBatchPhotoTags(
  fileids: number[],
  signal?: AbortSignal,
): Promise<BatchTagInspectResult> {
  return fetchJson<BatchTagInspectResult>("/api/manage/photos/tags/inspect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileids }),
    signal,
  });
}

export function setClusterCover(
  backend: "recognize" | "tags",
  name: string,
  fileid: number,
): Promise<{ ok: boolean; backend: "recognize" | "tags"; name: string; fileid: number }> {
  return fetchJson("/api/manage/covers/set", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ backend, name, fileid }),
  });
}

export function deletePhoto(fileid: number): Promise<{ ok: boolean; fileid: number }> {
  return fetchJson<{ ok: boolean; fileid: number }>(`/api/manage/photos/${fileid}`, {
    method: "DELETE",
  });
}

export function batchDeletePhotos(fileids: number[], retainedFileId?: number): Promise<BatchTagUpdateResult> {
  return fetchJson<BatchTagUpdateResult>("/api/manage/photos/delete/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileids, retainedFileId }),
  });
}

/* ---------------- Apple Photos Feature APIs ---------------- */

export function setPhotoFavorite(
  fileid: number,
  favorite: boolean,
): Promise<{ ok: boolean; fileid: number; favorite: boolean }> {
  return fetchJson(`/api/manage/photos/${fileid}/favorite`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ favorite }),
  });
}

export function batchSetPhotoFavorite(
  fileids: number[],
  favorite: boolean,
): Promise<BatchTagUpdateResult & { favorite: boolean }> {
  return fetchJson("/api/manage/photos/favorite/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileids, favorite }),
  });
}

export function setPhotosHidden(
  fileids: number[],
  hidden: boolean,
): Promise<BatchTagUpdateResult & { hidden: boolean; tagId: number }> {
  return fetchJson("/api/manage/photos/hidden", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileids, hidden }),
  });
}

export function fetchExcludedIds(signal?: AbortSignal): Promise<ExcludedIdsResponse> {
  return fetchJson<ExcludedIdsResponse>("/api/manage/excluded-ids", { signal });
}

export function createShareLink(fileid: number, expireDays = 30): Promise<ShareLinkResult> {
  return fetchJson<ShareLinkResult>("/api/manage/share", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileid, expireDays }),
  });
}

export function fetchTrashItems(
  signal?: AbortSignal,
): Promise<{ items: TrashPhotoItem[]; total: number }> {
  return fetchJson("/api/manage/trash", { signal });
}

export function restoreTrashItems(
  hrefs: string[],
): Promise<{ ok: boolean; succeeded: string[]; failed: Array<{ href: string; error: string }> }> {
  return fetchJson("/api/manage/trash/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hrefs }),
  });
}

export function trashPreviewUrl(href: string): string {
  return `/api/manage/trash/preview?href=${encodeURIComponent(href)}`;
}

export function fetchRecentlyAdded(
  limit = 150,
  signal?: AbortSignal,
): Promise<{ items: PhotoItem[]; total: number }> {
  return fetchJson(`/api/recent-added?limit=${limit}`, { signal });
}

export function fetchPlaceInsights(
  signal?: AbortSignal,
): Promise<{ places: PlaceInsight[] }> {
  return fetchJson("/api/insights/places", { signal });
}

export function fetchSinglePlaceInsight(
  osmId: number | string,
  signal?: AbortSignal,
): Promise<PlaceInsight> {
  return fetchJson(`/api/insights/place/${encodeURIComponent(String(osmId))}`, { signal });
}

export function fetchTrips(signal?: AbortSignal): Promise<{ trips: TripInsight[] }> {
  return fetchJson("/api/insights/trips", { signal });
}

export function fetchDuplicatesStatus(signal?: AbortSignal): Promise<DuplicatesStatus> {
  return fetchJson<DuplicatesStatus>("/api/duplicates/status", { signal });
}

export function fetchDuplicateGroups(
  kind: "all" | "exact" | "similar" = "all",
  limit = 60,
  signal?: AbortSignal,
): Promise<{ available: boolean; reason?: string; groups: DuplicateGroup[] }> {
  return fetchJson(`/api/duplicates/groups?kind=${kind}&limit=${limit}`, { signal });
}

export function fetchShareLinks(
  signal?: AbortSignal,
): Promise<{ items: ShareLinkItem[]; total: number }> {
  return fetchJson("/api/manage/shares", { signal });
}

export function revokeShareLink(id: string): Promise<{ ok: boolean; id: string }> {
  return fetchJson(`/api/manage/shares/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function permanentlyDeleteTrashItems(
  hrefs: string[],
): Promise<{ ok: boolean; succeeded: string[]; failed: Array<{ href: string; error: string }> }> {
  return fetchJson("/api/manage/trash/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hrefs }),
  });
}

export function renamePersonCluster(
  id: number,
  name: string,
): Promise<{ ok: boolean; id: number; name: string }> {
  return fetchJson(`/api/manage/people/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}
