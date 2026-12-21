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
  fetchOcrStatus,
  fetchPeople,
  fetchPlaces,
  fetchTags,
  searchOcr,
  thumbUrl,
} from "../lib/api";
import { formatCount } from "../lib/format";
import type {
  OcrSearchResultItem,
  OcrStatus,
  PersonCluster,
  PhotoItem,
  PlaceCluster,
  TagCluster,
} from "../types";
import { IosNavBar } from "./IosNavBar";

interface SearchViewProps {
  query: string;
  onQueryChange: (next: string) => void;
  onBack: () => void;
  onOpenPhoto: (photos: PhotoItem[], index: number) => void;
  onOpenPerson?: (person: PersonCluster) => void;
  onOpenPlace?: (place: PlaceCluster) => void;
  onOpenTag?: (tag: TagCluster) => void;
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

  // Unified metadata indexes (People, Places, Tags)
  const [people, setPeople] = useState<PersonCluster[]>([]);
  const [places, setPlaces] = useState<PlaceCluster[]>([]);
  const [tags, setTags] = useState<TagCluster[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    fetchOcrStatus(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setStatus(next);
        setAvailable(next.available);
      })
      .catch(() => undefined);

    Promise.allSettled([
      fetchPeople(controller.signal),
      fetchPlaces(controller.signal),
      fetchTags(controller.signal),
    ]).then(([ppl, plc, tgs]) => {
      if (controller.signal.aborted) return;
      if (ppl.status === "fulfilled") setPeople(ppl.value);
      if (plc.status === "fulfilled") setPlaces(plc.value);
      if (tgs.status === "fulfilled") setTags(tgs.value);
    });
    return () => controller.abort();
  }, []);

  const trimmed = query.trim();
  const terms = useMemo(
    () => trimmed.toLowerCase().split(/\s+/).filter(Boolean),
    [trimmed],
  );

  // Instant metadata matches across People, Places, and Tags
  const matchedPeople = useMemo(() => {
    if (terms.length === 0) return [];
    return people
      .filter((p) => {
        const name = (p.name || "").toLowerCase();
        return name && terms.some((t) => name.includes(t));
      })
      .slice(0, 6);
  }, [people, terms]);

  const matchedPlaces = useMemo(() => {
    if (terms.length === 0) return [];
    return places
      .filter((p) => {
        const name = (p.name || "").toLowerCase();
        return name && terms.some((t) => name.includes(t));
      })
      .slice(0, 8);
  }, [places, terms]);

  const matchedTags = useMemo(() => {
    if (terms.length === 0) return [];
    return tags
      .filter((t) => {
        const name = (t.name || "").toLowerCase();
        return name && name !== "已隐藏" && terms.some((term) => name.includes(term));
      })
      .slice(0, 12);
  }, [tags, terms]);

  const hasMetadataMatches =
    matchedPeople.length > 0 || matchedPlaces.length > 0 || matchedTags.length > 0;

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

  const photos = useMemo(() => results.map(toPhotoItem), [results]);
  const indexMissing = !available || (status !== null && !status.available);
  const showSkeleton = loading && results.length === 0 && !hasMetadataMatches;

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
              placeholder="搜人物、地点、标签或画面文字（发票、车牌、招牌…）"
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
                {status?.available
                  ? `支持人物、地点、标签与 ${formatCount(status.indexed)} 张照片的离线文字检索（${formatCount(status.withText)} 张含文字）`
                  : "输入人物、地点、标签关键词即可直达；运行 ocr_index.py 后还可搜画面文字。"}
              </p>
              <p className="search-empty__hint">
                可输入多个关键词（如「发票」「西湖」「毕业照」「车牌」），用空格分隔。
              </p>
            </div>
          </div>
        )}

        {/* Instant Unified Matches: People / Places / Tags */}
        {trimmed && hasMetadataMatches && (
          <div className="unified-matches">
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

            {!showSkeleton && !error && results.length === 0 && !loading && !hasMetadataMatches && (
              <div className="empty-state search-empty">
                <div className="empty-state__icon">
                  <Search size={26} strokeWidth={1.6} />
                </div>
                <h3>没有找到相关内容</h3>
                <p>试试更短的关键词，或搜索人物名、地点名、标签名。</p>
              </div>
            )}

            {!showSkeleton && results.length > 0 && (
              <div className={`ocr-results-grid ${loading ? "is-loading" : ""}`}>
                {results.map((item, idx) => (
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

        {trimmed && indexMissing && !hasMetadataMatches && (
          <div className="empty-state search-empty">
            <div className="empty-state__icon">
              <ImageIcon size={26} strokeWidth={1.6} />
            </div>
            <h3>没有匹配的人物、地点或标签</h3>
            <p>
              运行 <code>python3 ai-tagger/ocr_index.py</code> 后还可搜索照片画面中的文字。
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
