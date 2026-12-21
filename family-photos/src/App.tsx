import { useCallback, useEffect, useRef, useState } from "react";
import { AmapPhotosView } from "./components/AmapPhotosView";
import { PeopleView, TagsView } from "./components/CollectionsViews";
import { ExploreView } from "./components/ExploreView";
import { IosNavBar } from "./components/IosNavBar";
import { Lightbox } from "./components/Lightbox";
import { LoginView } from "./components/LoginView";
import { SettingsSheet } from "./components/SettingsSheet";
import {
  SfDiscoverIcon,
  SfLibraryIcon,
  SfMapIcon,
  SfMemoriesIcon,
} from "./components/SfIcons";
import { TimelineView } from "./components/TimelineView";
import { fetchSession, logout } from "./lib/api";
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
  DrilldownState,
  MediaFilter,
  PersonCluster,
  PhotoItem,
  PlaceCluster,
  SessionState,
  TagCluster,
} from "./types";

interface LightboxState {
  photos: PhotoItem[];
  index: number;
}

function AppShell() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [route, setRoute] = useState<NavRouteState>(() => resolveInitialRoute());
  const [discoverSub, setDiscoverSub] = useState<"people" | "tags">(() =>
    loadDiscoverSub(route.tab),
  );
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mapFocus, setMapFocus] = useState<{ lat: number; lon: number; label?: string } | null>(
    null,
  );

  const { tab, mediaFilter, drilldown } = route;

  const routeRef = useRef(route);
  routeRef.current = route;

  const lightboxOpenRef = useRef(false);
  lightboxOpenRef.current = lightbox !== null;

  useEffect(() => {
    void fetchSession()
      .then((s) => setSession(s))
      .catch(() =>
        setSession({
          authenticated: false,
          autoAuth: false,
          user: null,
          adminUrl: "",
        }),
      );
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
      setRoute(next);
    },
    [],
  );

  const switchTab = useCallback(
    (next: AppTab) => {
      const cur = routeRef.current;
      const nextRoute: NavRouteState = {
        tab: next,
        mediaFilter: cur.mediaFilter,
        drilldown: null,
      };
      commitRoute(nextRoute, "push");
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    },
    [commitRoute],
  );

  const handleMediaFilterChange = useCallback(
    (nextMedia: MediaFilter) => {
      const cur = routeRef.current;
      const nextRoute: NavRouteState = {
        ...cur,
        mediaFilter: nextMedia,
      };
      commitRoute(nextRoute, "replace");
    },
    [commitRoute],
  );

  const openPhoto = useCallback((photos: PhotoItem[], index: number) => {
    window.history.pushState({ fpLightbox: true }, "");
    setLightbox({ photos, index });
  }, []);

  const closeLightbox = useCallback(() => {
    setLightbox(null);
    if (window.history.state?.fpLightbox) {
      window.history.back();
    }
  }, []);

  const openDrilldown = useCallback(
    (next: DrilldownState) => {
      const cur = routeRef.current;
      const nextRoute: NavRouteState = {
        ...cur,
        drilldown: next,
      };
      commitRoute(nextRoute, "push", { fpDrilldown: true });
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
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
      setRoute(parentRoute);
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
      });
    },
    [openDrilldown],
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
    setSession((prev) =>
      prev ? { ...prev, authenticated: false, user: null } : prev,
    );
  };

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
  const isLibraryActive = tab === "library" && !drilldown;
  const isMapActive = tab === "map" && !drilldown;
  const isExploreActive = tab === "explore" && !drilldown;
  const isDiscoverActive = (tab === "people" || tab === "tags") && !drilldown;

  return (
    <div className="shell">
      <main className={`main ${isMapFullBleed ? "main--map" : ""}`}>
        {drilldown ? (
          <TimelineView
            title={drilldown.title}
            subtitle={drilldown.subtitle}
            filter={drilldown.filter}
            onBack={closeDrilldown}
            onOpenPhoto={openPhoto}
            onOpenSettings={handleOpenSettings}
          />
        ) : tab === "library" ? (
          <TimelineView
            title="图库"
            showMediaFilters
            mediaFilter={mediaFilter}
            onMediaFilterChange={handleMediaFilterChange}
            onOpenPhoto={openPhoto}
            onOpenSettings={handleOpenSettings}
          />
        ) : tab === "map" ? (
          <AmapPhotosView
            focusCoord={mapFocus}
            onClearFocus={handleClearFocus}
            onOpenPhoto={openPhoto}
            onOpenPlaceGallery={openPlace}
            onOpenSettings={handleOpenSettings}
          />
        ) : tab === "explore" ? (
          <ExploreView
            onOpenPhoto={openPhoto}
            onOpenPlace={openPlace}
            onOpenPerson={openPerson}
            onGoToTab={(target) => switchTab(target === "discover" ? "people" : target)}
            onOpenSettings={handleOpenSettings}
          />
        ) : (
          <div className="discover-page">
            <IosNavBar
              title="发现"
              onOpenSettings={handleOpenSettings}
              belowTitle={
                <div className="ios-segmented discover-segmented" role="tablist" aria-label="发现分类">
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
                </div>
              }
            />
            {tab === "people" ? (
              <PeopleView onSelect={openPerson} />
            ) : (
              <TagsView onSelect={openTag} />
            )}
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
          <span>精选</span>
        </button>
        <button
          type="button"
          className={`tabbar__btn ${isDiscoverActive ? "is-active" : ""}`}
          onClick={() => switchTab(discoverSub)}
          aria-current={isDiscoverActive ? "page" : undefined}
        >
          <SfDiscoverIcon size={24} filled={isDiscoverActive} />
          <span>发现</span>
        </button>
      </nav>

      {/* iOS Settings / Appearance Action Sheet */}
      <SettingsSheet
        open={settingsOpen}
        session={session}
        onClose={() => setSettingsOpen(false)}
        onLogout={handleLogout}
      />

      {/* Full-Screen Lightbox */}
      {lightbox && (
        <Lightbox
          photos={lightbox.photos}
          index={lightbox.index}
          onChangeIndex={(next) =>
            setLightbox((prev) => (prev ? { ...prev, index: next } : null))
          }
          onClose={closeLightbox}
          onJumpToMap={handleJumpToMap}
        />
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
