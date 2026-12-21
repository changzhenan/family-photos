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
  tags?: Array<{ id: number; name: string }>;
  places?: Array<{ osm_id: number; name: string }>;
  albums?: Array<{ album_id: number; name: string; cluster_id: string }>;
  recognize?: Array<{ id: number; user_id: string; name: string }>;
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

export type AppTab = "library" | "map" | "explore" | "people" | "tags";

export type MediaFilter = "all" | "fav" | "vid";

export interface DrilldownState {
  title: string;
  subtitle?: string;
  filter: TimelineFilter;
}

export type GridDensity = "comfortable" | "compact" | "justified";
