import { canReadIndex, indexDenied } from "./index-access.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/* ---------------- Local OCR Full-Text Search ---------------- */

const DEFAULT_OCR_DB_CANDIDATES = [
  path.join(projectRoot, "data", "ocr_index.db"),
];

function resolveOcrDbPath(config) {
  if (config.ocrDbPath) return config.ocrDbPath;
  for (const candidate of DEFAULT_OCR_DB_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return DEFAULT_OCR_DB_CANDIDATES[0];
}

let ocrSqliteModule;
async function loadOcrSqlite() {
  if (ocrSqliteModule !== undefined) return ocrSqliteModule;
  try {
    ocrSqliteModule = await import("node:sqlite");
  } catch {
    ocrSqliteModule = null;
  }
  return ocrSqliteModule;
}

const ocrDbHandles = new Map();

async function openOcrDb(config) {
  const dbPath = resolveOcrDbPath(config);
  if (!dbPath || !fs.existsSync(dbPath)) {
    return { available: false, reason: "index_not_found" };
  }
  const sqlite = await loadOcrSqlite();
  if (!sqlite || !sqlite.DatabaseSync) {
    return { available: false, reason: "node_sqlite_unavailable" };
  }
  let stat;
  try {
    stat = fs.statSync(dbPath);
  } catch {
    return { available: false, reason: "index_not_found" };
  }
  const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  let entry = ocrDbHandles.get(dbPath);
  if (entry && entry.stamp !== stamp) {
    try {
      entry.db.close();
    } catch {
      // ignore close error
    }
    ocrDbHandles.delete(dbPath);
    entry = null;
  }
  if (!entry) {
    try {
      const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      entry = { db, stamp };
      ocrDbHandles.set(dbPath, entry);
    } catch (err) {
      return { available: false, reason: "open_failed", error: err?.message || String(err) };
    }
  }
  if (!canReadIndex(entry.db, config)) return indexDenied;
  return { available: true, db: entry.db, dbPath };
}

function escapeSqlLike(value) {
  return String(value).replace(/[\\%_]/g, "\\$&");
}

function parseDatetakenEpoch(dt) {
  const ms = Date.parse(String(dt || "").replace(" ", "T"));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

function makeOcrSnippet(text, terms) {
  const lower = text.toLowerCase();
  let idx = -1;
  for (const term of terms) {
    const pos = lower.indexOf(term.toLowerCase());
    if (pos >= 0 && (idx === -1 || pos < idx)) idx = pos;
  }
  if (idx < 0) idx = 0;
  const start = Math.max(0, idx - 24);
  const end = Math.min(text.length, start + 110);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

export async function handleOcrRequest(req, res, pathname, parsed, config, sendJson) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "仅支持 GET 请求" }, {}, req);
    return true;
  }

  if (pathname === "/api/ocr/status") {
    try {
      const opened = await openOcrDb(config);
      if (!opened.available) {
        sendJson(
          res,
          200,
          {
            available: false,
            reason: opened.reason,
            ...(opened.error ? { error: opened.error } : {}),
            indexed: 0,
            withText: 0,
            lastUpdated: null,
          },
          {},
          req,
        );
        return true;
      }
      const row = opened.db
        .prepare(
          "SELECT COUNT(*) AS indexed, SUM(CASE WHEN ocr_text <> '' THEN 1 ELSE 0 END) AS withText, MAX(updated_at) AS lastUpdated FROM photo_ocr",
        )
        .get();
      sendJson(
        res,
        200,
        {
          available: true,
          indexed: Number(row?.indexed || 0),
          withText: Number(row?.withText || 0),
          lastUpdated: row?.lastUpdated || null,
        },
        {},
        req,
      );
    } catch (err) {
      sendJson(
        res,
        200,
        {
          available: false,
          reason: "read_error",
          error: err?.message || "读取 OCR 索引失败",
          indexed: 0,
          withText: 0,
          lastUpdated: null,
        },
        {},
        req,
      );
    }
    return true;
  }

  if (pathname === "/api/ocr/search") {
    const q = String(parsed.searchParams.get("q") || "").trim();
    if (!q) {
      sendJson(res, 400, { error: "请输入要搜索的文字" }, {}, req);
      return true;
    }
    const limitRaw = Number(parsed.searchParams.get("limit") || 120);
    const limit = Math.max(1, Math.min(200, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 120));
    const terms = Array.from(new Set(q.split(/\s+/).filter(Boolean))).slice(0, 6);

    const opened = await openOcrDb(config);
    if (!opened.available) {
      sendJson(
        res,
        200,
        {
          query: q,
          terms,
          total: 0,
          limit,
          available: false,
          reason: opened.reason,
          results: [],
        },
        {},
        req,
      );
      return true;
    }

    try {
      const where = terms.map(() => "ocr_text LIKE ? ESCAPE '\\'").join(" AND ");
      const params = terms.map((t) => `%${escapeSqlLike(t)}%`);
      const countRow = opened.db
        .prepare(`SELECT COUNT(*) AS n FROM photo_ocr WHERE ocr_text <> '' AND ${where}`)
        .get(...params);
      const rows = opened.db
        .prepare(
          `SELECT fileid, rel_path, datetaken, width, height, etag, ocr_text
           FROM photo_ocr
           WHERE ocr_text <> '' AND ${where}
           ORDER BY datetaken DESC, fileid DESC
           LIMIT ?`,
        )
        .all(...params, limit);

      const results = rows.map((row) => {
        const text = String(row.ocr_text || "");
        return {
          fileid: Number(row.fileid),
          basename: path.posix.basename(String(row.rel_path || "")),
          datetaken: String(row.datetaken || ""),
          epoch: parseDatetakenEpoch(row.datetaken),
          w: Number(row.width || 0),
          h: Number(row.height || 0),
          etag: row.etag ? String(row.etag) : null,
          text,
          snippet: makeOcrSnippet(text, terms),
        };
      });

      sendJson(
        res,
        200,
        {
          query: q,
          terms,
          total: Number(countRow?.n || 0),
          limit,
          available: true,
          results,
        },
        {},
        req,
      );
    } catch (err) {
      sendJson(res, 500, { error: err?.message || "OCR 搜索失败" }, {}, req);
    }
    return true;
  }

  return false;
}
