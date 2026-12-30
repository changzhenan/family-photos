const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/**
 * Memories 的 dayid 是 UTC 纪元天数 (Math.floor(unix_sec / 86400))
 */
export function dayIdToDate(dayid: number): Date | null {
  if (!Number.isFinite(dayid) || dayid <= 0) return null;
  return new Date(dayid * 86400 * 1000);
}

export function dayIdToYmd(dayid: number): { year: number; month: number; day: number; weekday: number } | null {
  if (!Number.isFinite(dayid) || dayid <= 0) return null;
  const d = new Date(dayid * 86400 * 1000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
  };
}

export function formatDayHeading(dayid: number): { title: string; subtitle: string; year: number } {
  const ymd = dayIdToYmd(dayid);
  if (!ymd) return { title: "未知日期", subtitle: "", year: 0 };

  const now = new Date();
  const isThisYear = ymd.year === now.getFullYear();
  const isToday =
    isThisYear && ymd.month === now.getMonth() + 1 && ymd.day === now.getDate();

  const yesterday = new Date(now.getTime() - 86400000);
  const isYesterday =
    ymd.year === yesterday.getFullYear() &&
    ymd.month === yesterday.getMonth() + 1 &&
    ymd.day === yesterday.getDate();

  if (isToday) {
    return {
      title: "今天",
      subtitle: `${ymd.month}月${ymd.day}日 ${WEEKDAYS[ymd.weekday]}`,
      year: ymd.year,
    };
  }
  if (isYesterday) {
    return {
      title: "昨天",
      subtitle: `${ymd.month}月${ymd.day}日 ${WEEKDAYS[ymd.weekday]}`,
      year: ymd.year,
    };
  }

  return {
    title: isThisYear
      ? `${ymd.month}月${ymd.day}日`
      : `${ymd.year}年${ymd.month}月${ymd.day}日`,
    subtitle: WEEKDAYS[ymd.weekday],
    year: ymd.year,
  };
}

export function formatPhotoDateTime(dateTaken: number | undefined, epoch: number): string {
  return dateTaken && Number.isFinite(dateTaken)
    ? formatFullDateTime(dateTaken, "memories")
    : formatFullDateTime(epoch);
}

export function formatFullDateTime(epochSec?: number, source: "epoch" | "memories" = "epoch"): string {
  if (!epochSec || !Number.isFinite(epochSec)) return "未知时间";
  const d = new Date(epochSec * 1000);
  const useUtc = source === "memories";
  const year = useUtc ? d.getUTCFullYear() : d.getFullYear();
  const month = (useUtc ? d.getUTCMonth() : d.getMonth()) + 1;
  const day = useUtc ? d.getUTCDate() : d.getDate();
  const weekday = useUtc ? d.getUTCDay() : d.getDay();
  const hh = String(useUtc ? d.getUTCHours() : d.getHours()).padStart(2, "0");
  const mm = String(useUtc ? d.getUTCMinutes() : d.getMinutes()).padStart(2, "0");
  return `${year}年${month}月${day}日 ${WEEKDAYS[weekday]} ${hh}:${mm}`;
}

export function formatDuration(seconds?: number): string {
  if (!seconds || seconds <= 0) return "0:00";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatExposure(val?: number | string): string | null {
  if (val === undefined || val === null || val === "") return null;
  if (typeof val === "string") {
    if (val.includes("/")) return `${val}s`;
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return val;
    val = num;
  }
  if (val >= 1) return `${Number(val.toFixed(1))}s`;
  const denom = Math.round(1 / val);
  return `1/${denom}s`;
}

export function formatFocalLength(val?: number | string): string | null {
  if (val === undefined || val === null || val === "") return null;
  const num = typeof val === "number" ? val : parseFloat(String(val));
  if (!Number.isFinite(num) || num <= 0) return null;
  return `${Math.round(num)} mm`;
}

export function formatAperture(val?: number | string): string | null {
  if (val === undefined || val === null || val === "") return null;
  const num = typeof val === "number" ? val : parseFloat(String(val));
  if (!Number.isFinite(num) || num <= 0) return null;
  return `ƒ/${Number(num.toFixed(1))}`;
}

export function formatCount(n: number): string {
  return n.toLocaleString("zh-CN");
}

export function formatCompactCount(n: number): string {
  if (n >= 10000) {
    const val = (n / 10000).toFixed(1).replace(/\.0$/, "");
    return `${val}万`;
  }
  return String(n);
}
