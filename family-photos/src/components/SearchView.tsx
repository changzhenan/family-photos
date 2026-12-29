import { useEffect, useMemo, useRef, useState } from "react";
import {
  Calendar,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Search,
  Tag,
  Users,
  X,
} from "lucide-react";
import {
  fetchDays,
  fetchExcludedIds,
  fetchOcrStatus,
  fetchPeople,
  fetchPlaces,
  fetchSemanticStatus,
  fetchTags,
  searchOcr,
  searchSemantic,
  thumbUrl,
} from "../lib/api";
import { dayIdToDate, formatCount } from "../lib/format";
import type {
  DayBucket,
  OcrSearchResultItem,
  OcrStatus,
  PersonCluster,
  PhotoItem,
  PlaceCluster,
  SemanticSearchResultItem,
  SemanticStatus,
  TagCluster,
} from "../types";
import { IosNavBar } from "./IosNavBar";
import { SemanticResultsSection } from "./SemanticResultsSection";

interface SearchViewProps {
  query: string;
  onQueryChange: (next: string) => void;
  onBack: () => void;
  onOpenPhoto: (photos: PhotoItem[], index: number) => void;
  onOpenPerson?: (person: PersonCluster) => void;
  onOpenPlace?: (place: PlaceCluster) => void;
  onOpenTag?: (tag: TagCluster) => void;
  onOpenDateRange?: (title: string, dayIds: number[]) => void;
  onOpenSettings: () => void;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const parts = useMemo(() => {
    const cleaned = terms
      .map((t) => t.trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    if (cleaned.length === 0) return [{ text, hit: false }];
    const re = new RegExp(`(${cleaned.map(escapeRegExp).join("|")})`, "gi");
    const termSet = new Set(cleaned.map((t) => t.toLowerCase()));
    return text
      .split(re)
      .filter((p) => p !== "")
      .map((p) => ({ text: p, hit: termSet.has(p.toLowerCase()) }));
  }, [text, terms]);

  return (
    <>
      {parts.map((part, idx) =>
        part.hit ? (
          <mark key={idx} className="ocr-mark">
            {part.text}
          </mark>
        ) : (
          <span key={idx}>{part.text}</span>
        ),
      )}
    </>
  );
}

function toPhotoItem(item: OcrSearchResultItem): PhotoItem {
  return {
    fileid: item.fileid,
    dayid: 0,
    w: item.w,
    h: item.h,
    etag: item.etag ?? "",
    basename: item.basename,
    size: 0,
    epoch: item.epoch,
    mimetype: "image/*",
    indexed_at: 0,
  };
}

function formatDateLabel(datetaken: string): string {
  const ymd = (datetaken || "").slice(0, 10);
  return ymd ? ymd.replaceAll("-", "/") : "未知日期";
}

export function SearchView({
  query,
  onQueryChange,
  onBack,
  onOpenPhoto,
  onOpenPerson,
  onOpenPlace,
  onOpenTag,
  onOpenDateRange,
  onOpenSettings,
}: SearchViewProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<OcrStatus | null>(null);
  const [results, setResults] = useState<OcrSearchResultItem[]>([]);
  const [total, setTotal] = useState(0);
  const [resultTerms, setResultTerms] = useState<string[]>([]);
  const [searchedQuery, setSearchedQuery] = useState("");
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Local semantic visual search state
  const [semanticStatus, setSemanticStatus] = useState<SemanticStatus | null>(null);
  const [semanticResults, setSemanticResults] = useState<SemanticSearchResultItem[]>([]);
  const [semanticTotal, setSemanticTotal] = useState(0);
  const [semanticSearchedQuery, setSemanticSearchedQuery] = useState("");
  const [semanticAvailable, setSemanticAvailable] = useState(false);
  const [semanticLoading, setSemanticLoading] = useState(false);
  const [semanticError, setSemanticError] = useState<string | null>(null);

  // Unified metadata indexes (People, Places, Tags)
  const [people, setPeople] = useState<PersonCluster[]>([]);
  const [places, setPlaces] = useState<PlaceCluster[]>([]);
  const [tags, setTags] = useState<TagCluster[]>([]);
  const [days, setDays] = useState<DayBucket[]>([]);
  const [hiddenIds, setHiddenIds] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    const controller = new AbortController();
    fetchOcrStatus(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setStatus(next);
        setAvailable(next.available);
      })
      .catch(() => undefined);

    fetchSemanticStatus(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setSemanticStatus(next);
        setSemanticAvailable(next.available);
      })
      .catch(() => undefined);

    Promise.allSettled([
      fetchPeople(controller.signal),
      fetchPlaces(controller.signal),
      fetchTags(controller.signal),
      fetchDays(undefined, controller.signal),
      fetchExcludedIds(controller.signal),
    ]).then(([ppl, plc, tgs, dys, excl]) => {
      if (controller.signal.aborted) return;
      if (ppl.status === "fulfilled") setPeople(ppl.value);
      if (plc.status === "fulfilled") setPlaces(plc.value);
      if (tgs.status === "fulfilled") setTags(tgs.value);
      if (dys.status === "fulfilled") setDays(dys.value);
      if (excl.status === "fulfilled") setHiddenIds(new Set(excl.value.hiddenIds));
    });
    return () => controller.abort();
  }, []);

  const trimmed = query.trim();
  const terms = useMemo(
    () => trimmed.toLowerCase().split(/\s+/).filter(Boolean),
    [trimmed],
  );

  // Instant metadata matches across Dates, People, Places, and Tags (AND logic for multi-term)
  const matchedDates = useMemo(() => {
    if (!trimmed || days.length === 0) return [];
    const nowYear = new Date().getFullYear();
    const normalized = trimmed
      .replace(/今年/g, String(nowYear))
      .replace(/去年/g, String(nowYear - 1))
      .replace(/前年/g, String(nowYear - 2));

    const ymMatch = normalized.match(/(19\d{2}|20\d{2})\s*[年\-/.]\s*(1[0-2]|0?[1-9])\s*月?/);
    const yMatch = normalized.match(/\b(19\d{2}|20\d{2})\b|(19\d{2}|20\d{2})年/);
    const mOnlyMatch = !ymMatch && !yMatch ? normalized.match(/^(1[0-2]|0?[1-9])月$/) : null;

    const out: Array<{ key: string; label: string; count: number; dayIds: number[] }> = [];

    if (ymMatch) {
      const targetY = Number(ymMatch[1]);
      const targetM = Number(ymMatch[2]);
      const hits = days.filter((b) => {
        const d = dayIdToDate(b.dayid);
        return d && d.getUTCFullYear() === targetY && d.getUTCMonth() + 1 === targetM;
      });
      if (hits.length > 0) {
        out.push({
          key: `${targetY}-${targetM}`,
          label: `${targetY} 年 ${targetM} 月`,
          count: hits.reduce((s, b) => s + b.count, 0),
          dayIds: hits.map((b) => b.dayid),
        });
      }
    } else if (yMatch) {
      const targetY = Number(yMatch[1] || yMatch[2]);
      const hits = days.filter((b) => {
        const d = dayIdToDate(b.dayid);
        return d && d.getUTCFullYear() === targetY;
      });
      if (hits.length > 0) {
        out.push({
          key: String(targetY),
          label: `${targetY} 年全年`,
          count: hits.reduce((s, b) => s + b.count, 0),
          dayIds: hits.map((b) => b.dayid),
        });
      }
    } else if (mOnlyMatch) {
      const targetM = Number(mOnlyMatch[1]);
      const hits = days.filter((b) => {
        const d = dayIdToDate(b.dayid);
        return d && d.getUTCMonth() + 1 === targetM;
      });
      if (hits.length > 0) {
        out.push({
          key: `m-${targetM}`,
          label: `历年 ${targetM} 月`,
          count: hits.reduce((s, b) => s + b.count, 0),
          dayIds: hits.map((b) => b.dayid),
        });
      }
    }
    return out;
  }, [trimmed, days]);

  const matchedPeople = useMemo(() => {
    if (terms.length === 0) return [];
    return people
      .filter((p) => {
        const name = (p.name || "").toLowerCase();
        return name && terms.every((t) => name.includes(t));
      })
      .slice(0, 6);
  }, [people, terms]);

  const matchedPlaces = useMemo(() => {
    if (terms.length === 0) return [];
    return places
      .filter((p) => {
        const name = (p.name || "").toLowerCase();
        return name && terms.every((t) => name.includes(t));
      })
      .slice(0, 8);
  }, [places, terms]);

  const matchedTags = useMemo(() => {
    if (terms.length === 0) return [];
    return tags
      .filter((t) => {
        const name = (t.name || "").toLowerCase();
        return name && name !== "已隐藏" && terms.every((term) => name.includes(term));
      })
      .slice(0, 12);
  }, [tags, terms]);

  const hasMetadataMatches =
    matchedDates.length > 0 ||
    matchedPeople.length > 0 ||
    matchedPlaces.length > 0 ||
    matchedTags.length > 0;

  useEffect(() => {
    if (!trimmed) {
      setResults([]);
      setTotal(0);
      setResultTerms([]);
      setSearchedQuery("");
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      searchOcr(trimmed, controller.signal, 120)
        .then((res) => {
          if (controller.signal.aborted) return;
          setAvailable(res.available);
          setResults(res.results);
          setTotal(res.total);
          setResultTerms(res.terms ?? trimmed.split(/\s+/).filter(Boolean));
          setSearchedQuery(res.query);
          setLoading(false);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setError(err instanceof Error ? err.message : "搜索失败");
          setLoading(false);
        });
    }, 220);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed]);

  const semanticReady = semanticStatus?.available ?? false;

  useEffect(() => {
    if (!trimmed || !semanticReady) {
      setSemanticResults([]);
      setSemanticTotal(0);
      setSemanticSearchedQuery("");
      setSemanticLoading(false);
      setSemanticError(null);
      return;
    }

    const controller = new AbortController();
    setSemanticLoading(true);
    setSemanticError(null);
    const timer = window.setTimeout(() => {
      searchSemantic(trimmed, controller.signal, 60)
        .then((res) => {
          if (controller.signal.aborted) return;
          setSemanticAvailable(res.available);
          setSemanticResults(res.results);
          setSemanticTotal(res.total);
          setSemanticSearchedQuery(res.query);
          setSemanticError(res.available ? null : res.error || null);
          setSemanticLoading(false);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setSemanticError(err instanceof Error ? err.message : "语义搜索失败");
          setSemanticLoading(false);
        });
    }, 280);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, semanticReady]);

  const visibleResults = useMemo(
    () => (hiddenIds.size === 0 ? results : results.filter((r) => !hiddenIds.has(r.fileid))),
    [results, hiddenIds],
  );
  const visibleSemanticResults = useMemo(
    () =>
      hiddenIds.size === 0
        ? semanticResults
        : semanticResults.filter((r) => !hiddenIds.has(r.fileid)),
    [semanticResults, hiddenIds],
  );
  const photos = useMemo(() => visibleResults.map(toPhotoItem), [visibleResults]);
  const indexMissing = !available || (status !== null && !status.available);
  const hasAnyVisualHit = visibleSemanticResults.length > 0 || semanticLoading;
  const showSkeleton = loading && results.length === 0 && !hasMetadataMatches && !hasAnyVisualHit;

  return (
    <div className="search-page">
      <IosNavBar
        title="搜索"
        onBack={onBack}
        onOpenSettings={onOpenSettings}
        belowTitle={
          <div className="ios-search-field search-page__field">
            <Search size={15} className="ios-search-field__icon" />
            <input
              ref={inputRef}
              className="ios-search-field__input search-page__input"
              placeholder="搜人物、地点、标签、画面内容（圣诞、海边、猫…）或文字"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              autoFocus
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="search"
              aria-label="统一聚合搜索"
            />
            {query && (
              <button
                type="button"
                className="ios-search-field__clear"
                aria-label="清空搜索"
                onClick={() => {
                  onQueryChange("");
                  inputRef.current?.focus();
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>
        }
      />

      <div className="search-page__body">
        {!trimmed && (
          <div className="search-suggestions">
            {people.length > 0 && (
              <section className="search-suggest-block">
                <h4 className="search-suggest-title">
                  <Users size={13} /> 家人与人物
                </h4>
                <div className="search-chip-row">
                  {people.slice(0, 8).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="search-chip"
                      onClick={() => onOpenPerson?.(p)}
                    >
                      <span>{p.name || "未命名"}</span>
                      <span className="search-chip__cnt tnum">{formatCount(p.count)}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {places.length > 0 && (
              <section className="search-suggest-block">
                <h4 className="search-suggest-title">
                  <MapPin size={13} /> 常去地点
                </h4>
                <div className="search-chip-row">
                  {places.slice(0, 10).map((pl) => (
                    <button
                      key={pl.osm_id}
                      type="button"
                      className="search-chip"
                      onClick={() => onOpenPlace?.(pl)}
                    >
                      <span>{pl.name}</span>
                      <span className="search-chip__cnt tnum">{formatCount(pl.count)}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <div className="empty-state search-empty" style={{ paddingTop: 20 }}>
              <div className="empty-state__icon">
                <Calendar size={24} strokeWidth={1.6} />
              </div>
              <h3>一站式聚合搜索</h3>
              <p>
                {semanticStatus?.available && status?.available
                  ? `已启用本地智能搜图（${formatCount(semanticStatus.indexed)} 张画面理解）与文字识别（${formatCount(status.withText)} 张含文字），支持人物、地点、年份、标签一站直达。`
                  : semanticStatus?.available
                    ? `已启用本地智能搜图（${formatCount(semanticStatus.indexed)} 张画面理解），支持人物、地点、年份、标签与任意场景词搜索。`
                    : status?.available
                      ? `支持人物、地点、年份、标签与 ${formatCount(status.indexed)} 张照片的离线文字检索（${formatCount(status.withText)} 张含文字）`
                      : "输入人物、地点、年份（如 2024、2024年5月、去年）或标签关键词即可直达。"}
              </p>
              <p className="search-empty__hint">
                可输入场景或物体（如「圣诞」「海边」「蛋糕」「雪人」），也可搜「发票」「车牌」「西湖」。
              </p>
            </div>
          </div>
        )}

        {/* Instant Unified Matches: Dates / People / Places / Tags */}
        {trimmed && hasMetadataMatches && (
          <div className="unified-matches">
            {matchedDates.length > 0 && (
              <div className="search-suggest-block">
                <h4 className="search-suggest-title">
                  <Calendar size={13} /> 匹配时间
                </h4>
                <div className="search-chip-row">
                  {matchedDates.map((d) => (
                    <button
                      key={d.key}
                      type="button"
                      className="search-chip search-chip--accent"
                      onClick={() => onOpenDateRange?.(d.label, d.dayIds)}
                    >
                      <span>{d.label}</span>
                      <span className="search-chip__cnt tnum">{formatCount(d.count)} 张</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {matchedPeople.length > 0 && (
              <div className="search-suggest-block">
                <h4 className="search-suggest-title">
                  <Users size={13} /> 匹配人物
                </h4>
                <div className="search-chip-row">
                  {matchedPeople.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="search-chip search-chip--accent"
                      onClick={() => onOpenPerson?.(p)}
                    >
                      <span>{p.name}</span>
                      <span className="search-chip__cnt tnum">{formatCount(p.count)} 张</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {matchedPlaces.length > 0 && (
              <div className="search-suggest-block">
                <h4 className="search-suggest-title">
                  <MapPin size={13} /> 匹配地点
                </h4>
                <div className="search-chip-row">
                  {matchedPlaces.map((pl) => (
                    <button
                      key={pl.osm_id}
                      type="button"
                      className="search-chip search-chip--accent"
                      onClick={() => onOpenPlace?.(pl)}
                    >
                      <span>{pl.name}</span>
                      <span className="search-chip__cnt tnum">{formatCount(pl.count)} 张</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {matchedTags.length > 0 && (
              <div className="search-suggest-block">
                <h4 className="search-suggest-title">
                  <Tag size={13} /> 匹配标签
                </h4>
                <div className="search-chip-row">
                  {matchedTags.map((tg) => (
                    <button
                      key={tg.id}
                      type="button"
                      className="search-chip"
                      onClick={() => onOpenTag?.(tg)}
                    >
                      <span>#{tg.name.replace(/^#/, "")}</span>
                      <span className="search-chip__cnt tnum">{formatCount(tg.count)} 张</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Semantic Visual Search Results */}
        {trimmed && (
          <SemanticResultsSection
            query={trimmed}
            searchedQuery={semanticSearchedQuery}
            results={visibleSemanticResults}
            total={semanticTotal}
            loading={semanticLoading}
            error={semanticError}
            available={semanticAvailable}
            onOpenPhoto={onOpenPhoto}
          />
        )}

        {/* OCR Full-Text Results */}
        {trimmed && !indexMissing && (
          <>
            <div className="ocr-results-meta" role="status">
              {loading && <Loader2 size={14} className="spin" />}
              <span>
                {error
                  ? error
                  : loading && !searchedQuery
                    ? "正在检索画面文字…"
                    : total > 0
                      ? `画面文字命中 ${formatCount(total)} 张包含「${searchedQuery || trimmed}」的照片${
                          total > results.length ? `（展示前 ${results.length} 张）` : ""
                        }`
                      : loading
                        ? "正在检索画面文字…"
                        : hasMetadataMatches
                          ? "画面文字中无额外命中"
                          : `没有找到包含「${trimmed}」的照片`}
              </span>
            </div>

            {showSkeleton && (
              <div className="ocr-results-grid">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="ocr-card ocr-card--skeleton">
                    <div className="skeleton-box ocr-card__thumb-skeleton" />
                    <div className="ocr-card__body">
                      <div className="skeleton-box ocr-card__line-skeleton" />
                      <div className="skeleton-box ocr-card__line-skeleton ocr-card__line-skeleton--short" />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!showSkeleton && !error && visibleResults.length === 0 && !loading && !hasMetadataMatches && !hasAnyVisualHit && (
              <div className="empty-state search-empty">
                <div className="empty-state__icon">
                  <Search size={26} strokeWidth={1.6} />
                </div>
                <h3>没有找到相关内容</h3>
                <p>试试更短的关键词，或搜索人物名、地点名、年份或标签名。</p>
              </div>
            )}

            {!showSkeleton && visibleResults.length > 0 && (
              <div className={`ocr-results-grid ${loading ? "is-loading" : ""}`}>
                {visibleResults.map((item, idx) => (
                  <button
                    key={item.fileid}
                    type="button"
                    className="ocr-card"
                    onClick={() => onOpenPhoto(photos, idx)}
                    aria-label={`查看 ${item.basename}（${formatDateLabel(item.datetaken)}）`}
                  >
                    <div className="ocr-card__thumb">
                      <img
                        src={thumbUrl(item.fileid, item.etag, 256, true)}
                        alt={item.basename}
                        loading={idx < 8 ? "eager" : "lazy"}
                        decoding="async"
                        draggable={false}
                      />
                    </div>
                    <div className="ocr-card__body">
                      <div className="ocr-card__snippet">
                        <Highlight
                          text={item.snippet || item.text.slice(0, 100)}
                          terms={resultTerms}
                        />
                      </div>
                      <div className="ocr-card__meta tnum">
                        <span>{formatDateLabel(item.datetaken)}</span>
                        <span className="ocr-card__filename">{item.basename}</span>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {trimmed && indexMissing && !hasMetadataMatches && !hasAnyVisualHit && (
          <div className="empty-state search-empty">
            <div className="empty-state__icon">
              <ImageIcon size={26} strokeWidth={1.6} />
            </div>
            <h3>没有匹配的人物、地点或标签</h3>
            <p>开启本地文字识别索引后，还可直接搜索照片画面中的文字。</p>
          </div>
        )}
      </div>
    </div>
  );
}
