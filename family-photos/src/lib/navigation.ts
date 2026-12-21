import type {
  AppTab,
  DrilldownState,
  GridDensity,
  MediaFilter,
  TimelineFilter,
  UtilitySection,
} from "../types";

export interface NavRouteState {
  tab: AppTab;
  mediaFilter: MediaFilter;
  drilldown: DrilldownState | null;
  /** OCR/Unified search query, only meaningful when tab === "search" */
  searchQuery?: string;
  /** Utilities sub-view when tab === "utilities" */
  utilitySection?: UtilitySection;
}

export type MapStyleMode = "standard" | "satellite";

export interface SavedMapView {
  lat: number;
  lng: number;
  zoom: number;
}

const VALID_TABS: readonly AppTab[] = [
  "library",
  "map",
  "explore",
  "people",
  "tags",
  "search",
  "utilities",
];
const VALID_MEDIA: readonly MediaFilter[] = ["all", "fav", "vid", "recent"];
const VALID_UTILITY_SECTIONS: readonly UtilitySection[] = ["hub", "duplicates", "trash", "hidden"];
const VALID_DENSITIES: readonly GridDensity[] = ["comfortable", "compact", "justified"];
const DRILL_KEYS = ["places", "recognize", "tags", "albums"] as const;
type DrillKey = (typeof DRILL_KEYS)[number];

const DEFAULT_DRILL_SUBTITLE: Record<DrillKey, string> = {
  places: "足迹地点",
  recognize: "人物",
  tags: "标签",
  albums: "相册",
};

const NAV_STORAGE_KEY = "family-photos-nav-v1";
const DISCOVER_SUB_KEY = "family-photos-discover-sub-v1";
const DENSITY_STORAGE_KEY = "family-photos-density-v1";
const MAP_STYLE_STORAGE_KEY = "family-photos-map-style-v1";
const MAP_VIEW_STORAGE_KEY = "family-photos-map-view-v1";

export const DEFAULT_ROUTE: NavRouteState = {
  tab: "library",
  mediaFilter: "all",
  drilldown: null,
};

function isAppTab(v: unknown): v is AppTab {
  return typeof v === "string" && (VALID_TABS as readonly string[]).includes(v);
}

function isMediaFilter(v: unknown): v is MediaFilter {
  return typeof v === "string" && (VALID_MEDIA as readonly string[]).includes(v);
}

function isUtilitySection(v: unknown): v is UtilitySection {
  return typeof v === "string" && (VALID_UTILITY_SECTIONS as readonly string[]).includes(v);
}

function isDrillKey(v: unknown): v is DrillKey {
  return typeof v === "string" && (DRILL_KEYS as readonly string[]).includes(v);
}

function extractPrimaryDrill(filter: TimelineFilter): { key: DrillKey; value: string } | null {
  for (const key of DRILL_KEYS) {
    const val = filter[key];
    if (typeof val === "string" && val.length > 0) {
      return { key, value: val };
    }
  }
  return null;
}

function sanitizeDrilldown(raw: unknown): DrilldownState | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.title !== "string" || !obj.title.trim()) return null;
  if (!obj.filter || typeof obj.filter !== "object") return null;

  const filterRaw = obj.filter as Record<string, unknown>;
  const filter: TimelineFilter = {};
  for (const key of DRILL_KEYS) {
    if (typeof filterRaw[key] === "string" && filterRaw[key]) {
      filter[key] = filterRaw[key] as string;
    }
  }
  if (typeof filterRaw.mapbounds === "string" && filterRaw.mapbounds) {
    filter.mapbounds = filterRaw.mapbounds;
  }
  if (filterRaw.fav === true) filter.fav = true;
  if (filterRaw.vid === true) filter.vid = true;

  if (Object.keys(filter).length === 0) return null;

  const subtitle = typeof obj.subtitle === "string" && obj.subtitle ? obj.subtitle : undefined;
  return { title: obj.title, subtitle, filter };
}

export function parseRouteFromSearch(search: string): NavRouteState | null {
  const params = new URLSearchParams(search);
  const tabParam = params.get("tab");
  const drillParam = params.get("drill");

  if (!tabParam && !drillParam) {
    return null;
  }

  const tab: AppTab = isAppTab(tabParam) ? tabParam : "library";
  const mediaParam = params.get("media");
  const mediaFilter: MediaFilter = isMediaFilter(mediaParam) ? mediaParam : "all";

  let drilldown: DrilldownState | null = null;
  if (isDrillKey(drillParam)) {
    const val = params.get("val");
    if (val) {
      const title = (params.get("title") || val).replace(/^#/, "");
      const sub = params.get("sub") || DEFAULT_DRILL_SUBTITLE[drillParam];
      drilldown = {
        title,
        subtitle: sub,
        filter: { [drillParam]: val },
      };
    }
  }

  const searchQuery = tab === "search" ? params.get("q") || "" : undefined;
  const utilParam = params.get("util");
  const utilitySection: UtilitySection | undefined =
    tab === "utilities" ? (isUtilitySection(utilParam) ? utilParam : "hub") : undefined;
  return {
    tab,
    mediaFilter,
    drilldown,
    ...(searchQuery !== undefined ? { searchQuery } : {}),
    ...(utilitySection !== undefined ? { utilitySection } : {}),
  };
}

export function buildRouteUrl(route: NavRouteState): string {
  const params = new URLSearchParams();
  params.set("tab", route.tab);

  if (route.tab === "search") {
    if (route.searchQuery) params.set("q", route.searchQuery);
    return `/?${params.toString()}`;
  }

  if (route.tab === "utilities") {
    if (route.utilitySection && route.utilitySection !== "hub") {
      params.set("util", route.utilitySection);
    }
    return `/?${params.toString()}`;
  }

  if (route.drilldown) {
    const primary = extractPrimaryDrill(route.drilldown.filter);
    if (primary) {
      params.set("drill", primary.key);
      params.set("val", primary.value);
      params.set("title", route.drilldown.title);
      if (
        route.drilldown.subtitle &&
        route.drilldown.subtitle !== DEFAULT_DRILL_SUBTITLE[primary.key]
      ) {
        params.set("sub", route.drilldown.subtitle);
      }
    }
  } else if (route.tab === "library" && route.mediaFilter !== "all") {
    params.set("media", route.mediaFilter);
  }

  const query = params.toString();
  return query ? `/?${query}` : "/";
}

export function routesEqual(a: NavRouteState, b: NavRouteState): boolean {
  if (a.tab !== b.tab || a.mediaFilter !== b.mediaFilter) return false;
  if ((a.searchQuery ?? "") !== (b.searchQuery ?? "")) return false;
  if ((a.utilitySection ?? "") !== (b.utilitySection ?? "")) return false;
  if (!a.drilldown && !b.drilldown) return true;
  if (!a.drilldown || !b.drilldown) return false;
  return (
    a.drilldown.title === b.drilldown.title &&
    a.drilldown.subtitle === b.drilldown.subtitle &&
    JSON.stringify(a.drilldown.filter) === JSON.stringify(b.drilldown.filter)
  );
}

export function loadSavedRoute(): NavRouteState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(NAV_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const tab: AppTab = isAppTab(parsed.tab) ? parsed.tab : "library";
    const mediaFilter: MediaFilter = isMediaFilter(parsed.mediaFilter)
      ? parsed.mediaFilter
      : "all";
    const drilldown = sanitizeDrilldown(parsed.drilldown);
    const searchQuery =
      tab === "search" && typeof parsed.searchQuery === "string" ? parsed.searchQuery : undefined;
    return {
      tab,
      mediaFilter,
      drilldown,
      ...(searchQuery !== undefined ? { searchQuery } : {}),
    };
  } catch {
    return null;
  }
}

export function saveRoute(route: NavRouteState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify(route));
  } catch {
    // ignore storage quota or privacy mode errors
  }
}

export function resolveInitialRoute(): NavRouteState {
  if (typeof window === "undefined") return DEFAULT_ROUTE;
  const fromUrl = parseRouteFromSearch(window.location.search);
  if (fromUrl) return fromUrl;
  const saved = loadSavedRoute();
  if (saved) return saved;
  return DEFAULT_ROUTE;
}

export function loadDiscoverSub(initialTab: AppTab): "people" | "tags" {
  if (initialTab === "people" || initialTab === "tags") return initialTab;
  if (typeof window === "undefined") return "people";
  try {
    const saved = window.localStorage.getItem(DISCOVER_SUB_KEY);
    if (saved === "people" || saved === "tags") return saved;
  } catch {
    // ignore
  }
  return "people";
}

export function saveDiscoverSub(sub: "people" | "tags"): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DISCOVER_SUB_KEY, sub);
  } catch {
    // ignore
  }
}

export function loadDensity(): GridDensity {
  if (typeof window === "undefined") return "comfortable";
  try {
    const saved = window.localStorage.getItem(DENSITY_STORAGE_KEY);
    if (saved && (VALID_DENSITIES as readonly string[]).includes(saved)) {
      return saved as GridDensity;
    }
  } catch {
    // ignore
  }
  return "comfortable";
}

export function saveDensity(density: GridDensity): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DENSITY_STORAGE_KEY, density);
  } catch {
    // ignore
  }
}

export function loadMapStyle(): MapStyleMode {
  if (typeof window === "undefined") return "standard";
  try {
    const saved = window.localStorage.getItem(MAP_STYLE_STORAGE_KEY);
    if (saved === "standard" || saved === "satellite") return saved;
  } catch {
    // ignore
  }
  return "standard";
}

export function saveMapStyle(style: MapStyleMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MAP_STYLE_STORAGE_KEY, style);
  } catch {
    // ignore
  }
}

export function loadMapView(): SavedMapView | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(MAP_VIEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedMapView>;
    if (
      typeof parsed.lat === "number" &&
      typeof parsed.lng === "number" &&
      typeof parsed.zoom === "number" &&
      Number.isFinite(parsed.lat) &&
      Number.isFinite(parsed.lng) &&
      Number.isFinite(parsed.zoom) &&
      parsed.lat >= -90 &&
      parsed.lat <= 90 &&
      parsed.lng >= -180 &&
      parsed.lng <= 180 &&
      parsed.zoom >= 3 &&
      parsed.zoom <= 18
    ) {
      return { lat: parsed.lat, lng: parsed.lng, zoom: parsed.zoom };
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveMapView(view: SavedMapView): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      MAP_VIEW_STORAGE_KEY,
      JSON.stringify({
        lat: Number(view.lat.toFixed(6)),
        lng: Number(view.lng.toFixed(6)),
        zoom: view.zoom,
      }),
    );
  } catch {
    // ignore
  }
}

export function getDocumentTitle(route: NavRouteState): string {
  if (route.drilldown) {
    return `${route.drilldown.title} · 家庭相册`;
  }
  switch (route.tab) {
    case "map":
      return "地图 · 家庭相册";
    case "explore":
      return "精选 · 家庭相册";
    case "search": {
      const q = (route.searchQuery || "").trim();
      if (!q) return "搜索 · 家庭相册";
      const short = q.length > 20 ? `${q.slice(0, 20)}…` : q;
      return `搜索「${short}」 · 家庭相册`;
    }
    case "people":
    case "tags":
      return "发现 · 家庭相册";
    case "utilities":
      if (route.utilitySection === "duplicates") return "重复项目 · 家庭相册";
      if (route.utilitySection === "trash") return "最近删除 · 家庭相册";
      if (route.utilitySection === "hidden") return "已隐藏 · 家庭相册";
      return "实用工具 · 家庭相册";
    case "library":
    default:
      if (route.mediaFilter === "fav") return "个人收藏 · 家庭相册";
      if (route.mediaFilter === "vid") return "视频 · 家庭相册";
      if (route.mediaFilter === "recent") return "最近添加 · 家庭相册";
      return "家庭相册";
  }
}
