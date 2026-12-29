import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IosNavBar } from "./components/IosNavBar";
import { LoginView } from "./components/LoginView";
import {
  SfDiscoverIcon,
  SfLibraryIcon,
  SfMapIcon,
  SfMemoriesIcon,
} from "./components/SfIcons";
import { TimelineView } from "./components/TimelineView";
import { fetchBootstrap, logout, setUnauthorizedHandler } from "./lib/api";
import { clearAllClientCaches } from "./lib/cache";
import { hasHiddenPin, isHiddenUnlocked } from "./lib/preferences";
import {
  buildRouteUrl,
  getDocumentTitle,
  loadDiscoverSub,
  parseRouteFromSearch,
  resolveInitialRoute,
  routesEqual,
  saveDiscoverSub,
  saveRoute,
  type NavRouteState,
} from "./lib/navigation";
import { ThemeProvider } from "./lib/theme";
import type {
  AppTab,
  CoverTarget,
  DayBucket,
  DrilldownState,
  PersonCluster,
  PhotoItem,
  PhotoTag,
  PlaceCluster,
  SessionState,
  TagCluster,
  TimelineFilter,
  TripInsight,
  UtilitySection,
} from "./types";

// Code-split heavy/non-initial views (removes Leaflet ~155KB + CSS from first screen!)
const AmapPhotosView = lazy(() =>
  import("./components/AmapPhotosView").then((m) => ({ default: m.AmapPhotosView })),
);
const ExploreView = lazy(() =>
  import("./components/ExploreView").then((m) => ({ default: m.ExploreView })),
);
const PeopleView = lazy(() =>
  import("./components/CollectionsViews").then((m) => ({ default: m.PeopleView })),
);
const TagsView = lazy(() =>
  import("./components/CollectionsViews").then((m) => ({ default: m.TagsView })),
);
const Lightbox = lazy(() =>
  import("./components/Lightbox").then((m) => ({ default: m.Lightbox })),
);
const SearchView = lazy(() =>
  import("./components/SearchView").then((m) => ({ default: m.SearchView })),
);
const UtilitiesView = lazy(() =>
  import("./components/UtilitiesView").then((m) => ({ default: m.UtilitiesView })),
);
const SettingsSheet = lazy(() =>
  import("./components/SettingsSheet").then((m) => ({ default: m.SettingsSheet })),
);

interface LightboxState {
  photos: PhotoItem[];
  index: number;
  coverContext?: CoverTarget | null;
  onRequestMore?: () => Promise<PhotoItem[]>;
}

function getInitialBootstrapFilter(route: NavRouteState): {
  includeDays: boolean;
  filter?: TimelineFilter;
} {
  if (route.drilldown) {
    return { includeDays: true, filter: route.drilldown.filter };
  }
  if (route.tab === "library") {
    const filter: TimelineFilter = {};
    if (route.mediaFilter === "fav") filter.fav = true;
    if (route.mediaFilter === "vid") filter.vid = true;
    return { includeDays: true, filter };
  }
  return { includeDays: false };
}

function RouteFallback() {
  return (
    <div className="day-placeholder photo-grid photo-grid--comfortable" style={{ paddingTop: 18 }}>
      {Array.from({ length: 12 }).map((_, i) => (
        <div key={i} className="skeleton-box" />
      ))}
    </div>
  );
}

function AppShell() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [bootstrapDays, setBootstrapDays] = useState<DayBucket[] | null>(null);
  const [route, setRoute] = useState<NavRouteState>(() => resolveInitialRoute());
  const [discoverSub, setDiscoverSub] = useState<"people" | "tags">(() =>
    loadDiscoverSub(route.tab),
  );
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mapFocus, setMapFocus] = useState<{ lat: number; lon: number; label?: string } | null>(
    null,
  );
  const [removedDrillFileIds, setRemovedDrillFileIds] = useState<Set<number>>(() => new Set());
  const [deletedFileIds, setDeletedFileIds] = useState<Set<number>>(() => new Set());
  const [favoriteOverrides, setFavoriteOverrides] = useState<Record<number, boolean>>({});

  const { tab, mediaFilter, drilldown } = route;

  const routeRef = useRef(route);
  routeRef.current = route;

  const scrollPositionsRef = useRef<Map<string, number>>(new Map());

  const lightboxOpenRef = useRef(false);
  lightboxOpenRef.current = lightbox !== null;

  // Global 401 handler: automatically return to login screen on expired session
  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearAllClientCaches();
      setBootstrapDays(null);
      setLightbox(null);
      setSession((prev) =>
        prev && prev.authenticated ? { ...prev, authenticated: false, user: null } : prev,
      );
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // Guard direct URL access to "已隐藏" tag drilldown -> force PIN check via utilities/hidden
  useEffect(() => {
    if (
      route.drilldown?.filter.tags === "已隐藏" &&
      hasHiddenPin() &&
      !isHiddenUnlocked()
    ) {
      const redirected: NavRouteState = {
        tab: "utilities",
        mediaFilter: route.mediaFilter,
        drilldown: null,
        utilitySection: "hidden",
      };
      window.history.replaceState({ fpNav: true }, "", buildRouteUrl(redirected));
      setRoute(redirected);
    }
  }, [route]);

  // Single combined bootstrap call: verifies session + loads initial days + warms first-screen thumbs
  useEffect(() => {
    const controller = new AbortController();
    const { includeDays, filter } = getInitialBootstrapFilter(routeRef.current);
    void fetchBootstrap(filter, includeDays, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.days) setBootstrapDays(res.days);
        setSession(res.session);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setSession({
          authenticated: false,
          autoAuth: false,
          user: null,
          adminUrl: "",
        });
      });
    return () => controller.abort();
  }, []);

  // Normalize initial history entry so refresh / back always has an explicit URL
  useEffect(() => {
    const initial = routeRef.current;
    const targetUrl = buildRouteUrl(initial);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (currentUrl !== targetUrl || !window.history.state?.fpNav) {
      window.history.replaceState({ ...(window.history.state ?? {}), fpNav: true }, "", targetUrl);
    }
    saveRoute(initial);
  }, []);

  // Keep localStorage, discoverSub, and document.title synced with current route
  useEffect(() => {
    saveRoute(route);
    document.title = getDocumentTitle(route);
    if (route.tab === "people" || route.tab === "tags") {
      setDiscoverSub(route.tab);
      saveDiscoverSub(route.tab);
    }
    setRemovedDrillFileIds(new Set());
  }, [route]);

  // Support browser back/forward and iOS/Android swipe-back
  useEffect(() => {
    const onPopState = () => {
      if (lightboxOpenRef.current) {
        setLightbox(null);
      }
      const fromUrl = parseRouteFromSearch(window.location.search);
      if (fromUrl) {
        setRoute((prev) => (routesEqual(prev, fromUrl) ? prev : fromUrl));
        const savedY = scrollPositionsRef.current.get(buildRouteUrl(fromUrl));
        if (typeof savedY === "number") {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              window.scrollTo({ top: savedY, behavior: "instant" as ScrollBehavior });
            });
          });
        }
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const commitRoute = useCallback(
    (next: NavRouteState, mode: "push" | "replace", extraState?: Record<string, unknown>) => {
      const nextUrl = buildRouteUrl(next);
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      const state = { fpNav: true, ...(extraState ?? {}) };
      if (mode === "push" && nextUrl !== currentUrl) {
        window.history.pushState(state, "", nextUrl);
      } else {
        window.history.replaceState(state, "", nextUrl);
      }
      setBootstrapDays(null);
      setRoute(next);
    },
    [],
  );

  const switchTab = useCallback(
    (next: AppTab) => {
      const cur = routeRef.current;
      scrollPositionsRef.current.set(buildRouteUrl(cur), window.scrollY);
      const nextRoute: NavRouteState = {
        tab: next,
        mediaFilter: "all",
        drilldown: null,
        ...(next === "utilities" ? { utilitySection: "hub" as UtilitySection } : {}),
      };
      commitRoute(nextRoute, "push");
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    },
    [commitRoute],
  );

  const openPhoto = useCallback(
    (
      photos: PhotoItem[],
      index: number,
      coverContext?: CoverTarget | null,
      onRequestMore?: () => Promise<PhotoItem[]>,
    ) => {
      window.history.pushState({ fpLightbox: true }, "");
      setLightbox({ photos, index, coverContext: coverContext ?? null, onRequestMore });
    },
    [],
  );

  const lightboxMoreBusyRef = useRef(false);
  const handleLightboxRequestMore = useCallback(() => {
    const cur = lightbox;
    if (!cur?.onRequestMore || lightboxMoreBusyRef.current) return;
    lightboxMoreBusyRef.current = true;
    void cur
      .onRequestMore()
      .then((extra) => {
        if (!Array.isArray(extra) || extra.length === 0) return;
        setLightbox((prev) => {
          if (!prev) return null;
          const seen = new Set(prev.photos.map((p) => p.fileid));
          const appended = extra.filter((p) => !seen.has(p.fileid));
          if (appended.length === 0) return prev;
          return { ...prev, photos: [...prev.photos, ...appended] };
        });
      })
      .catch(() => undefined)
      .finally(() => {
        lightboxMoreBusyRef.current = false;
      });
  }, [lightbox]);

  const closeLightbox = useCallback(() => {
    setLightbox(null);
    if (window.history.state?.fpLightbox) {
      window.history.back();
    }
  }, []);

  const openDrilldown = useCallback(
    (next: DrilldownState) => {
      const cur = routeRef.current;
      scrollPositionsRef.current.set(buildRouteUrl(cur), window.scrollY);
      const nextRoute: NavRouteState = {
        ...cur,
        drilldown: next,
      };
      commitRoute(nextRoute, "push", { fpDrilldown: true });
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    },
    [commitRoute],
  );

  const openSearch = useCallback(() => {
    const cur = routeRef.current;
    scrollPositionsRef.current.set(buildRouteUrl(cur), window.scrollY);
    const nextRoute: NavRouteState = {
      tab: "search",
      mediaFilter: cur.mediaFilter,
      drilldown: null,
      searchQuery: "",
    };
    commitRoute(nextRoute, "push", { fpSearch: true });
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, [commitRoute]);

  const closeSearch = useCallback(() => {
    const cur = routeRef.current;
    const parentRoute: NavRouteState = {
      tab: "library",
      mediaFilter: cur.mediaFilter,
      drilldown: null,
    };
    if (window.history.state?.fpSearch) {
      setBootstrapDays(null);
      setRoute(parentRoute);
      window.history.back();
    } else {
      commitRoute(parentRoute, "replace");
    }
  }, [commitRoute]);

  const handleSearchQueryChange = useCallback(
    (nextQuery: string) => {
      const cur = routeRef.current;
      if (cur.tab !== "search") return;
      if ((cur.searchQuery ?? "") === nextQuery) return;
      commitRoute({ ...cur, searchQuery: nextQuery }, "replace");
    },
    [commitRoute],
  );

  const closeDrilldown = useCallback(() => {
    const cur = routeRef.current;
    const parentRoute: NavRouteState = {
      ...cur,
      drilldown: null,
    };
    if (window.history.state?.fpDrilldown) {
      setBootstrapDays(null);
      // TagsView reads the parent history entry on mount. Wait for popstate.
      if (cur.tab !== "tags") setRoute(parentRoute);
      window.history.back();
    } else {
      commitRoute(parentRoute, "replace");
    }
  }, [commitRoute]);

  const openPlace = useCallback(
    (place: PlaceCluster) => {
      openDrilldown({
        title: place.name,
        subtitle: "足迹地点",
        filter: { places: String(place.osm_id) },
        placeOsmId: place.osm_id,
      });
    },
    [openDrilldown],
  );

  const openTrip = useCallback(
    (trip: TripInsight) => {
      openDrilldown({
        title: trip.placeName,
        subtitle: trip.daysCount > 1 ? `${trip.daysCount} 天旅程` : "单日出游",
        filter: { places: String(trip.osm_id) },
        dayIds: trip.dayIds,
        placeOsmId: trip.osm_id,
      });
    },
    [openDrilldown],
  );

  const openTagName = useCallback(
    (tagName: string, title?: string) => {
      openDrilldown({
        title: title || tagName.replace(/^#/, ""),
        subtitle: "标签",
        filter: { tags: tagName },
      });
    },
    [openDrilldown],
  );

  const openUtility = useCallback(
    (section: UtilitySection) => {
      const cur = routeRef.current;
      commitRoute(
        {
          tab: "utilities",
          mediaFilter: cur.mediaFilter,
          drilldown: null,
          utilitySection: section,
        },
        "push",
      );
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    },
    [commitRoute],
  );

  const openMediaFilterFromUtility = useCallback(
    (media: "fav" | "vid" | "recent") => {
      commitRoute(
        {
          tab: "library",
          mediaFilter: media,
          drilldown: null,
        },
        "push",
      );
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    },
    [commitRoute],
  );

  const openPerson = useCallback(
    (person: PersonCluster) => {
      openDrilldown({
        title: person.name || "未命名人物",
        subtitle: "人物",
        filter: { recognize: `${person.user_id}/${person.id}` },
      });
    },
    [openDrilldown],
  );

  const openTag = useCallback(
    (tag: TagCluster) => {
      openDrilldown({
        title: tag.name.replace(/^#/, ""),
        subtitle: "标签",
        filter: { tags: tag.name },
      });
    },
    [openDrilldown],
  );

  const handleJumpToMap = useCallback(
    (lat: number, lon: number, label?: string) => {
      setLightbox(null);
      setMapFocus({ lat, lon, label });
      const nextRoute: NavRouteState = {
        tab: "map",
        mediaFilter: routeRef.current.mediaFilter,
        drilldown: null,
      };
      const mode = window.history.state?.fpLightbox ? "replace" : "push";
      commitRoute(nextRoute, mode);
    },
    [commitRoute],
  );

  const handleClearFocus = useCallback(() => setMapFocus(null), []);

  const handleOpenSettings = useCallback(() => setSettingsOpen(true), []);

  const handleLogout = async () => {
    await logout().catch(() => undefined);
    clearAllClientCaches();
    setBootstrapDays(null);
    setSession((prev) =>
      prev ? { ...prev, authenticated: false, user: null } : prev,
    );
  };

  const handleLightboxPhotoTagsChanged = useCallback(
    (fileid: number, change: { added?: PhotoTag; removed?: PhotoTag }) => {
      const activeTag = routeRef.current.drilldown?.filter.tags;
      if (activeTag && change.removed && change.removed.name === activeTag) {
        setRemovedDrillFileIds((prev) => {
          const next = new Set(prev);
          next.add(fileid);
          return next;
        });
      }
    },
    [],
  );

  const handleLightboxPhotoDeleted = useCallback((fileid: number) => {
    setDeletedFileIds((prev) => {
      const next = new Set(prev);
      next.add(fileid);
      return next;
    });
    setLightbox((prev) => {
      if (!prev) return null;
      const nextPhotos = prev.photos.filter((p) => p.fileid !== fileid);
      if (nextPhotos.length === 0) {
        if (window.history.state?.fpLightbox) {
          window.history.back();
        }
        return null;
      }
      const nextIdx = Math.min(prev.index, nextPhotos.length - 1);
      return { ...prev, photos: nextPhotos, index: nextIdx };
    });
  }, []);

  const handleLightboxPhotoFavoriteChanged = useCallback((fileid: number, favorite: boolean) => {
    setFavoriteOverrides((prev) => ({ ...prev, [fileid]: favorite }));
  }, []);

  const handleLightboxPhotoHiddenChanged = useCallback((fileid: number, hidden: boolean) => {
    const isViewingHidden =
      routeRef.current.tab === "utilities" && routeRef.current.utilitySection === "hidden";
    if ((hidden && !isViewingHidden) || (!hidden && isViewingHidden)) {
      setRemovedDrillFileIds((prev) => {
        const next = new Set(prev);
        next.add(fileid);
        return next;
      });
      setLightbox((prev) => {
        if (!prev) return null;
        const nextPhotos = prev.photos.filter((p) => p.fileid !== fileid);
        if (nextPhotos.length === 0) {
          if (window.history.state?.fpLightbox) {
            window.history.back();
          }
          return null;
        }
        const nextIdx = Math.min(prev.index, nextPhotos.length - 1);
        return { ...prev, photos: nextPhotos, index: nextIdx };
      });
    }
  }, []);

  const combinedRemovedIds = useMemo(() => {
    if (removedDrillFileIds.size === 0) return deletedFileIds;
    if (deletedFileIds.size === 0) return removedDrillFileIds;
    const merged = new Set(removedDrillFileIds);
    for (const id of deletedFileIds) merged.add(id);
    return merged;
  }, [removedDrillFileIds, deletedFileIds]);

  // Derive cover target when inside a Person or Tag drilldown
  const drilldownCoverTarget = useMemo<CoverTarget | null>(() => {
    if (!drilldown) return null;
    if (drilldown.filter.recognize) {
      return {
        backend: "recognize",
        name: drilldown.filter.recognize,
        label: drilldown.title,
      };
    }
    if (drilldown.filter.tags) {
      return {
        backend: "tags",
        name: drilldown.filter.tags,
        label: drilldown.title,
      };
    }
    return null;
  }, [drilldown]);

  // Native Apple-style Splash Screen while verifying session
  if (!session) {
    return (
      <div className="splash-screen" role="status" aria-label="正在打开家庭相册">
        <img src="/icon.svg" alt="家庭相册" className="splash-screen__icon" />
        <span className="splash-screen__title">家庭相册</span>
      </div>
    );
  }

  if (!session.authenticated) {
    return <LoginView onSuccess={(s) => setSession(s)} />;
  }

  const isMapFullBleed = tab === "map" && !drilldown;
  const isLibraryActive = (tab === "library" && !drilldown) || tab === "search";
  const isMapActive = tab === "map" && !drilldown;
  const isExploreActive = tab === "explore" && !drilldown;
  const isDiscoverActive = (tab === "people" || tab === "tags" || tab === "utilities") && !drilldown;

  return (
    <div className="shell">
      <main className={`main ${isMapFullBleed ? "main--map" : ""}`}>
        {drilldown ? (
          <TimelineView
            title={drilldown.title}
            subtitle={drilldown.subtitle}
            filter={drilldown.filter}
            dayIds={drilldown.dayIds}
            placeOsmId={drilldown.placeOsmId}
            initialDays={bootstrapDays}
            coverTarget={drilldownCoverTarget}
            removedFileIds={combinedRemovedIds}
            favoriteOverrides={favoriteOverrides}
            onBack={closeDrilldown}
            onOpenPhoto={openPhoto}
            onOpenSettings={handleOpenSettings}
          />
        ) : tab === "library" ? (
          <TimelineView
            title="图库"
            initialDays={bootstrapDays}
            removedFileIds={combinedRemovedIds}
            favoriteOverrides={favoriteOverrides}
            mediaFilter={mediaFilter}
            onOpenSearch={openSearch}
            onOpenPhoto={openPhoto}
            onOpenSettings={handleOpenSettings}
          />
        ) : tab === "search" ? (
          <Suspense fallback={<RouteFallback />}>
            <SearchView
              query={route.searchQuery ?? ""}
              onQueryChange={handleSearchQueryChange}
              onBack={closeSearch}
              onOpenPhoto={openPhoto}
              onOpenPerson={openPerson}
              onOpenPlace={openPlace}
              onOpenTag={openTag}
              onOpenDateRange={(title, dayIds) =>
                openDrilldown({
                  title,
                  subtitle: "时间筛选",
                  filter: {},
                  dayIds,
                })
              }
              onOpenSettings={handleOpenSettings}
            />
          </Suspense>
        ) : tab === "utilities" ? (
          <Suspense fallback={<RouteFallback />}>
            <UtilitiesView
              section={route.utilitySection ?? "hub"}
              removedFileIds={combinedRemovedIds}
              onChangeSection={(next) => openUtility(next)}
              onBack={() => switchTab("people")}
              onOpenTagName={openTagName}
              onOpenMediaFilter={openMediaFilterFromUtility}
              onOpenPhoto={openPhoto}
              onOpenSettings={handleOpenSettings}
              onPhotoDeleted={handleLightboxPhotoDeleted}
            />
          </Suspense>
        ) : tab === "map" ? (
          <Suspense fallback={<RouteFallback />}>
            <AmapPhotosView
              focusCoord={mapFocus}
              onClearFocus={handleClearFocus}
              onOpenPhoto={openPhoto}
              onOpenPlaceGallery={openPlace}
              onOpenSettings={handleOpenSettings}
            />
          </Suspense>
        ) : tab === "explore" ? (
          <Suspense fallback={<RouteFallback />}>
            <ExploreView
              onOpenPhoto={openPhoto}
              onOpenPlace={openPlace}
              onOpenTrip={openTrip}
              onOpenPerson={openPerson}
              onOpenTagName={openTagName}
              onOpenMediaFilter={openMediaFilterFromUtility}
              onOpenUtility={openUtility}
              onGoToTab={(target) => switchTab(target === "discover" ? "people" : target)}
              onOpenSettings={handleOpenSettings}
            />
          </Suspense>
        ) : (
          <div className="discover-page">
            <IosNavBar
              title="相簿"
              onOpenSettings={handleOpenSettings}
              belowTitle={
                <div className="ios-segmented discover-segmented" role="tablist" aria-label="相簿分类">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={discoverSub === "people"}
                    className={`ios-segmented__btn ${discoverSub === "people" ? "is-active" : ""}`}
                    onClick={() => switchTab("people")}
                  >
                    人物
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={discoverSub === "tags"}
                    className={`ios-segmented__btn ${discoverSub === "tags" ? "is-active" : ""}`}
                    onClick={() => switchTab("tags")}
                  >
                    标签
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={false}
                    className="ios-segmented__btn"
                    onClick={() => openUtility("hub")}
                  >
                    工具
                  </button>
                </div>
              }
            />
            <Suspense fallback={<RouteFallback />}>
              {tab === "people" ? (
                <PeopleView onSelect={openPerson} />
              ) : (
                <TagsView onSelect={openTag} />
              )}
            </Suspense>
          </div>
        )}
      </main>

      {/* Native iOS Frosted Glass Bottom Tab Bar (docked on mobile, floating pill on desktop) */}
      <nav className="tabbar" aria-label="底部导航">
        <button
          type="button"
          className={`tabbar__btn ${isLibraryActive ? "is-active" : ""}`}
          onClick={() => switchTab("library")}
          aria-current={isLibraryActive ? "page" : undefined}
        >
          <SfLibraryIcon size={24} filled={isLibraryActive} />
          <span>图库</span>
        </button>
        <button
          type="button"
          className={`tabbar__btn ${isMapActive ? "is-active" : ""}`}
          onClick={() => switchTab("map")}
          aria-current={isMapActive ? "page" : undefined}
        >
          <SfMapIcon size={24} filled={isMapActive} />
          <span>地图</span>
        </button>
        <button
          type="button"
          className={`tabbar__btn ${isExploreActive ? "is-active" : ""}`}
          onClick={() => switchTab("explore")}
          aria-current={isExploreActive ? "page" : undefined}
        >
          <SfMemoriesIcon size={24} filled={isExploreActive} />
          <span>回忆</span>
        </button>
        <button
          type="button"
          className={`tabbar__btn ${isDiscoverActive ? "is-active" : ""}`}
          onClick={() => switchTab(discoverSub)}
          aria-current={isDiscoverActive ? "page" : undefined}
        >
          <SfDiscoverIcon size={24} filled={isDiscoverActive} />
          <span>相簿</span>
        </button>
      </nav>

      {/* iOS Settings / Appearance Action Sheet (lazy) */}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsSheet
            open={settingsOpen}
            session={session}
            onClose={() => setSettingsOpen(false)}
            onLogout={handleLogout}
          />
        </Suspense>
      )}

      {/* Full-Screen Lightbox (lazy) */}
      {lightbox && (
        <Suspense fallback={null}>
          <Lightbox
            photos={lightbox.photos}
            index={lightbox.index}
            coverContext={lightbox.coverContext}
            onChangeIndex={(next) =>
              setLightbox((prev) => (prev ? { ...prev, index: next } : null))
            }
            onClose={closeLightbox}
            onJumpToMap={handleJumpToMap}
            onPhotoTagsChanged={handleLightboxPhotoTagsChanged}
            onPhotoDeleted={handleLightboxPhotoDeleted}
            onPhotoFavoriteChanged={handleLightboxPhotoFavoriteChanged}
            onPhotoHiddenChanged={handleLightboxPhotoHiddenChanged}
            onRequestMore={lightbox.onRequestMore ? handleLightboxRequestMore : undefined}
          />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AppShell />
    </ThemeProvider>
  );
}
