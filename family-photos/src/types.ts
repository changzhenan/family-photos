export interface SessionState {
  authenticated: boolean;
  autoAuth: boolean;
  user: {
    id: string;
    displayName: string;
  } | null;
  adminUrl: string;
}

export interface DayBucket {
  dayid: number;
  count: number;
  /** Preloaded first-screen photos returned directly by Memories /api/days */
  detail?: PhotoItem[];
}

export interface BootstrapResponse {
  session: SessionState;
  days: DayBucket[] | null;
}

export interface PhotoItem {
  fileid: number;
  dayid: number;
  w: number;
  h: number;
  etag: string;
  basename: string;
  size: number;
  epoch: number;
  mimetype: string;
  indexed_at: number;
  isvideo?: number;
  video_duration?: number;
  liveid?: number;
  pano?: number;
  isfavorite?: number;
  shared_by?: string;
}

export interface PhotoExif {
  Make?: string;
  Model?: string;
  LensModel?: string;
  FNumber?: number | string;
  ExposureTime?: number | string;
  ISO?: number | string;
  FocalLength?: number | string;
  FocalLengthIn35mmFormat?: number | string;
  GPSLatitude?: number;
  GPSLongitude?: number;
  GPSAltitude?: number;
  DateTimeOriginal?: string;
  [key: string]: unknown;
}

export interface PhotoTag {
  id: number;
  name: string;
}

export interface PhotoPersonRef {
  id: number;
  user_id: string;
  name: string;
}

export interface PhotoInfo {
  fileid: number;
  dayid: number;
  w: number;
  h: number;
  datetaken?: number;
  etag?: string;
  mimetype?: string;
  size?: number;
  basename?: string;
  filename?: string;
  mtime?: number;
  ownername?: string;
  address?: string;
  address_short?: string;
  exif?: PhotoExif;
  tags?: PhotoTag[];
  places?: Array<{ osm_id: number; name: string }>;
  albums?: Array<{ album_id: number; name: string; cluster_id: string }>;
  recognize?: PhotoPersonRef[];
}

export interface SystemTagItem {
  id: number;
  name: string;
  userVisible?: boolean;
  userAssignable?: boolean;
  count?: number;
}

export interface BatchTagInspectItem {
  id: number;
  name: string;
  count: number;
}

export interface BatchTagInspectResult {
  tags: BatchTagInspectItem[];
  inspectedCount: number;
}

export interface BatchTagUpdateResult {
  ok: boolean;
  succeeded: number[];
  failed: Array<{ fileid: number; error: string }>;
  alreadyMissing?: number[];
  indexWarning?: string | null;
}

export interface CoverTarget {
  backend: "recognize" | "tags";
  /** Cluster key for set-cover API (e.g. "admin/1" for recognize, tag.name for tags) */
  name: string;
  /** Human-readable display label (e.g. person name or tag name) */
  label: string;
}

export interface AlbumCluster {
  album_id: number;
  cluster_id: string;
  name: string;
  user: string;
  user_display?: string | null;
  count: number;
  cover?: number | null;
  cover_etag?: string | null;
  last_added_photo?: number | null;
  last_added_photo_etag?: string | null;
  created?: number;
  location?: string | null;
}

export interface PlaceCluster {
  osm_id: number;
  name: string;
  count: number;
  cover?: number | null;
  cover_etag?: string | null;
}

export interface PersonCluster {
  id: number;
  user_id: string;
  name: string;
  count: number;
  cover?: number | null;
  cover_etag?: string | null;
}

export interface TagCluster {
  id: number;
  name: string;
  city?: string;
  count: number;
  cover?: number | null;
  cover_etag?: string | null;
}

export interface MapCluster {
  id: number;
  /** [lat, lon] in WGS-84 from Memories */
  center: [number, number];
  count: number;
  preview: {
    fileid: number;
    dayid: number;
    mapcluster: number;
    h: number;
    w: number;
    indexed_at: number;
    etag: string;
  } | null;
}

export interface TimelineFilter {
  fav?: boolean;
  vid?: boolean;
  albums?: string;
  places?: string;
  tags?: string;
  recognize?: string;
  mapbounds?: string;
}

export type AppTab = "library" | "map" | "explore" | "people" | "tags" | "search" | "utilities";

export type MediaFilter = "all" | "fav" | "vid" | "recent";

export type UtilitySection = "hub" | "duplicates" | "trash" | "hidden";

export interface PlaceVisit {
  id: string;
  startDayId: number;
  endDayId: number;
  daysCount: number;
  photoCount: number;
  dayIds: number[];
}

export interface PlaceInsight extends PlaceCluster {
  totalDays: number;
  visitCount: number;
  lastVisitDayId: number | null;
  firstVisitDayId: number | null;
  visits: PlaceVisit[];
}

export interface TripInsight {
  id: string;
  osm_id: number;
  placeName: string;
  startDayId: number;
  endDayId: number;
  daysCount: number;
  photoCount: number;
  dayIds: number[];
  cover?: number | null;
  cover_etag?: string | null;
}

export interface TrashPhotoItem {
  href: string;
  fileid: number;
  filename: string;
  originalLocation: string;
  deletionTime: number;
  size: number;
  mimetype: string;
  isVideo: boolean;
}

export interface DuplicatePhotoItem {
  fileid: number;
  basename: string;
  relPath: string;
  datetaken: string;
  epoch: number;
  w: number;
  h: number;
  size: number;
  etag: string;
  isBest: boolean;
}

export interface DuplicateGroup {
  groupId: string;
  kind: "exact" | "similar" | string;
  itemCount: number;
  reclaimableBytes: number;
  bestFileId: number;
  avgDistance: number;
  items: DuplicatePhotoItem[];
}

export interface DuplicatesStatus {
  available: boolean;
  reason?: string;
  error?: string;
  scanned: number;
  exactGroups: number;
  similarGroups: number;
  totalGroups: number;
  reclaimableBytes: number;
  lastUpdated: string | null;
}

export interface ShareLinkResult {
  ok: boolean;
  url: string;
  token: string;
  expireDate: string;
  filename: string;
}

export interface ExcludedIdsResponse {
  hiddenTagName: string;
  hiddenIds: number[];
  clutterIds: number[];
  clutterTags: string[];
}

export interface PinnedCollectionItem {
  id: string;
  kind: "person" | "place" | "tag" | "utility";
  key: string;
  label: string;
  subtitle?: string;
  cover?: number | null;
  coverEtag?: string | null;
}

export interface DrilldownState {
  title: string;
  subtitle?: string;
  filter: TimelineFilter;
  /** Optional explicit dayid subset (e.g. for a specific Trip or Place Check-in visit) */
  dayIds?: number[];
  /** Optional place osm_id so TimelineView can show Check-in count & visit pills */
  placeOsmId?: number;
}

export type GridDensity = "comfortable" | "compact" | "justified";

export interface OcrSearchResultItem {
  fileid: number;
  basename: string;
  datetaken: string;
  epoch: number;
  w: number;
  h: number;
  etag: string | null;
  text: string;
  snippet: string;
}

export interface OcrSearchResponse {
  query: string;
  terms?: string[];
  total: number;
  limit: number;
  available: boolean;
  reason?: string;
  results: OcrSearchResultItem[];
}

export interface OcrStatus {
  available: boolean;
  reason?: string;
  error?: string;
  indexed: number;
  withText: number;
  lastUpdated: string | null;
}

export interface SemanticSearchResultItem {
  fileid: number;
  basename: string;
  relPath?: string;
  datetaken: string;
  epoch: number;
  w: number;
  h: number;
  etag: string | null;
  score: number;
}

export interface SemanticSearchResponse {
  query: string;
  total: number;
  limit: number;
  indexed?: number;
  elapsedMs?: number;
  available: boolean;
  reason?: string;
  error?: string;
  results: SemanticSearchResultItem[];
}

export interface SemanticStatus {
  available: boolean;
  reason?: string;
  error?: string;
  indexed: number;
  dim: number;
  model: string | null;
  lastUpdated: string | null;
  workerReady?: boolean;
}

export interface ShareLinkItem {
  id: string;
  token: string;
  url: string;
  path: string;
  filename: string;
  fileid: number;
  stime: number;
  expiration: string | null;
  mimetype: string;
}
