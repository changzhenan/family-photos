import type { DayBucket, GridDensity, PhotoItem } from "../types";

export interface DayLayoutItem {
  index: number;
  bucket: DayBucket;
  year: number;
  month: number;
  day: number;
  isYearStart: boolean;
  yearTotalCount: number;
  estimatedGridHeight: number;
  top: number;
  height: number;
  bottom: number;
}

export const RENDER_OVERSCAN_PX = 1400;
export const FETCH_OVERSCAN_PX = 750;
export const SCROLL_IDLE_MS = 1600;

export const DENSITY_CYCLE: readonly GridDensity[] = ["comfortable", "compact", "justified"];
export const DENSITY_LABEL: Record<GridDensity, string> = {
  comfortable: "标准网格",
  compact: "紧凑网格",
  justified: "原比例网格",
};

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function hydratePreloadedPhotos(daysList: DayBucket[]): Record<number, PhotoItem[]> {
  const initial: Record<number, PhotoItem[]> = {};
  for (const d of daysList) {
    if (Array.isArray(d.detail) && d.detail.length > 0) {
      initial[d.dayid] = d.detail;
    }
  }
  return initial;
}

export function estimateDayMetrics(
  count: number,
  isYearStart: boolean,
  showYearBanner: boolean,
  density: GridDensity,
  containerWidth: number,
  isMobile: boolean,
): { totalHeight: number; gridHeight: number } {
  const safeCount = Math.max(1, count);
  const safeWidth = Math.max(240, containerWidth);
  const yearBannerH = isYearStart && showYearBanner ? (isMobile ? 42 : 52) : 0;
  const headH = isMobile ? 32 : 36;
  const sectionPadBottom = isMobile ? 16 : 22;

  let gridH = 180;
  if (density === "comfortable") {
    const gap = 2;
    if (isMobile) {
      const gridW = safeWidth + 28;
      const tileH = (gridW - gap * 2) / 3;
      const rows = Math.ceil(safeCount / 3);
      gridH = rows * tileH + (rows - 1) * gap;
    } else {
      const cols = Math.max(1, Math.floor((safeWidth + gap) / (172 + gap)));
      const tileH = (safeWidth - gap * (cols - 1)) / cols;
      const rows = Math.ceil(safeCount / cols);
      gridH = rows * tileH + (rows - 1) * gap;
    }
  } else if (density === "compact") {
    const gap = 2;
    if (isMobile) {
      const gridW = safeWidth + 28;
      const tileH = (gridW - gap * 4) / 5;
      const rows = Math.ceil(safeCount / 5);
      gridH = rows * tileH + (rows - 1) * gap;
    } else {
      const cols = Math.max(1, Math.floor((safeWidth + gap) / (112 + gap)));
      const tileH = (safeWidth - gap * (cols - 1)) / cols;
      const rows = Math.ceil(safeCount / cols);
      gridH = rows * tileH + (rows - 1) * gap;
    }
  } else {
    const rowH = isMobile ? 126 : 206;
    const gap = 2;
    const gridW = isMobile ? safeWidth + 28 : safeWidth;
    const avgTileW = rowH * 1.18;
    const cols = Math.max(1, Math.round((gridW + gap) / (avgTileW + gap)));
    const rows = Math.ceil(safeCount / cols);
    gridH = rows * rowH + (rows - 1) * gap;
  }

  return {
    gridHeight: Math.round(gridH),
    totalHeight: Math.round(yearBannerH + headH + gridH + sectionPadBottom),
  };
}

export function findDayIndexAtY(layout: DayLayoutItem[], y: number): number {
  if (layout.length === 0) return 0;
  if (y <= 0) return 0;
  let lo = 0;
  let hi = layout.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (layout[mid].bottom <= y) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}
