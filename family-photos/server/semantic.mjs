import { canReadIndex, indexDenied } from "./index-access.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DEFAULT_SEMANTIC_DB_CANDIDATES = [
  path.join(projectRoot, "data", "semantic_index.db"),
];

const toolsDir = path.resolve(projectRoot, "..", "ai-tools");

// SigLIP 2 cosine similarity is naturally lower in magnitude than CLIP due to sigmoid loss.
const DEFAULT_MIN_SCORE = 0.076;
const RELATIVE_SCORE_RATIO = 0.78;
const WORKER_IDLE_TIMEOUT_SEC = 300;
const INDEX_CACHE_IDLE_MS = 10 * 60 * 1000;
const QUERY_CACHE_MAX = 64;

/* ---------------- IEEE-754 Float16 -> Float32 LUT ---------------- */

let f16Lut = null;
function getF16Lut() {
  if (f16Lut) return f16Lut;
  const lut = new Float32Array(65536);
  for (let h = 0; h < 65536; h += 1) {
    const sign = (h & 0x8000) !== 0 ? -1 : 1;
    const exp = (h >> 10) & 0x1f;
    const mant = h & 0x03ff;
    if (exp === 0) {
      lut[h] = sign * Math.pow(2, -14) * (mant / 1024);
    } else if (exp === 31) {
      lut[h] = mant === 0 ? sign * Infinity : 0;
    } else {
      lut[h] = sign * Math.pow(2, exp - 15) * (1 + mant / 1024);
    }
  }
  f16Lut = lut;
  return lut;
}

/* ---------------- SQLite Loader & Index Cache ---------------- */

let sqliteModule;
async function loadSqlite() {
  if (sqliteModule !== undefined) return sqliteModule;
  try {
    sqliteModule = await import("node:sqlite");
  } catch {
    sqliteModule = null;
  }
  return sqliteModule;
}

function resolveSemanticDbPath(config) {
  if (config.semanticDbPath) return config.semanticDbPath;
  for (const candidate of DEFAULT_SEMANTIC_DB_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return DEFAULT_SEMANTIC_DB_CANDIDATES[0];
}

function parseDatetakenEpoch(dt) {
  const ms = Date.parse(String(dt || "").replace(" ", "T"));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

function readDbMeta(db) {
  const meta = {};
  try {
    const rows = db.prepare("SELECT key, value FROM semantic_meta").all();
    for (const r of rows) {
      meta[String(r.key)] = String(r.value);
    }
  } catch {
    // ignore missing meta table
  }
  return meta;
}

let cachedIndex = null; // { dbPath, stamp, dim, model, meta, count, items, vectors: Uint16Array, lastUsedAt }
let indexEvictTimer = null;

function scheduleIndexEvict() {
  if (indexEvictTimer) clearTimeout(indexEvictTimer);
  indexEvictTimer = setTimeout(() => {
    if (cachedIndex && Date.now() - cachedIndex.lastUsedAt >= INDEX_CACHE_IDLE_MS) {
      cachedIndex = null;
    }
  }, INDEX_CACHE_IDLE_MS + 5000);
  if (indexEvictTimer.unref) indexEvictTimer.unref();
}

async function getSemanticStatus(config) {
  const dbPath = resolveSemanticDbPath(config);
  if (!dbPath || !fs.existsSync(dbPath)) {
    return { available: false, reason: "index_not_found", indexed: 0, dim: 0, model: null, lastUpdated: null };
  }
  const sqlite = await loadSqlite();
  if (!sqlite || !sqlite.DatabaseSync) {
    return { available: false, reason: "node_sqlite_unavailable", indexed: 0, dim: 0, model: null, lastUpdated: null };
  }
  let db;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    if (!canReadIndex(db, config)) return indexDenied;
    const row = db
      .prepare("SELECT COUNT(*) AS indexed, MAX(updated_at) AS lastUpdated FROM photo_embeddings")
      .get();
    const meta = readDbMeta(db);
    const indexed = Number(row?.indexed || 0);
    return {
      available: indexed > 0,
      ...(indexed === 0 ? { reason: "empty_index" } : {}),
      indexed,
      dim: Number(meta.dim || 0),
      model: meta.model_id || null,
      lastUpdated: row?.lastUpdated || meta.last_updated || null,
      workerReady: Boolean(workerState.proc && workerState.ready),
    };
  } catch (err) {
    return {
      available: false,
      reason: "read_error",
      error: err?.message || String(err),
      indexed: 0,
      dim: 0,
      model: null,
      lastUpdated: null,
    };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

async function loadVectorIndex(config) {
  const dbPath = resolveSemanticDbPath(config);
  if (!dbPath || !fs.existsSync(dbPath)) {
    return { available: false, reason: "index_not_found" };
  }
  const sqlite = await loadSqlite();
  if (!sqlite || !sqlite.DatabaseSync) {
    return { available: false, reason: "node_sqlite_unavailable" };
  }
  let stat;
  try {
    stat = fs.statSync(dbPath);
  } catch {
    return { available: false, reason: "index_not_found" };
  }
  const stamp = JSON.stringify([stat.ino, stat.mtimeMs, stat.size, config.ncUrl, config.indexUser, config.legacyIndexUser]);
  if (cachedIndex && cachedIndex.dbPath === dbPath && cachedIndex.stamp === stamp) {
    cachedIndex.lastUsedAt = Date.now();
    scheduleIndexEvict();
    return { available: true, index: cachedIndex };
  }

  let db;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    if (!canReadIndex(db, config)) return indexDenied;
    const meta = readDbMeta(db);
    const rows = db
      .prepare(
        `SELECT fileid, rel_path, datetaken, width, height, etag, embedding
         FROM photo_embeddings
         ORDER BY datetaken DESC, fileid DESC`,
      )
      .all();

    if (rows.length === 0) {
      return { available: false, reason: "empty_index" };
    }

    const firstBlob = rows[0].embedding;
    const dim = Number(meta.dim || 0) || Math.floor((firstBlob?.byteLength || 0) / 2);
    if (!dim) {
      return { available: false, reason: "invalid_embedding_dim" };
    }

    const expectedBytes = dim * 2;
    const vectors = new Uint16Array(rows.length * dim);
    const items = new Array(rows.length);
    let validCount = 0;

    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      const blob = r.embedding;
      if (!blob || blob.byteLength !== expectedBytes) continue;
      const view = new Uint16Array(blob.buffer, blob.byteOffset, dim);
      vectors.set(view, validCount * dim);
      const relPath = String(r.rel_path || "");
      const datetaken = String(r.datetaken || "");
      items[validCount] = {
        fileid: Number(r.fileid),
        basename: path.posix.basename(relPath) || String(r.fileid),
        relPath,
        datetaken,
        epoch: parseDatetakenEpoch(datetaken),
        w: Number(r.width || 0),
        h: Number(r.height || 0),
        etag: String(r.etag || ""),
      };
      validCount += 1;
    }

    cachedIndex = {
      dbPath,
      stamp,
      dim,
      model: meta.model_id || null,
      meta,
      count: validCount,
      items: validCount === rows.length ? items : items.slice(0, validCount),
      vectors: validCount === rows.length ? vectors : vectors.subarray(0, validCount * dim),
      lastUsedAt: Date.now(),
    };
    scheduleIndexEvict();
    return { available: true, index: cachedIndex };
  } catch (err) {
    return { available: false, reason: "open_failed", error: err?.message || String(err) };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

/* ---------------- On-Demand Text Encoder Worker ---------------- */

const queryVectorCache = new Map(); // query -> Float32Array
const workerState = {
  proc: null,
  ready: false,
  startingPromise: null,
  nextId: 1,
  pending: new Map(), // id -> { resolve, reject, timer }
  stdoutBuf: "",
  stderrTail: "",
};

function resetWorkerState(err) {
  workerState.proc = null;
  workerState.ready = false;
  workerState.startingPromise = null;
  workerState.stdoutBuf = "";
  for (const [, p] of workerState.pending) {
    clearTimeout(p.timer);
    p.reject(err || new Error("语义编码进程已退出"));
  }
  workerState.pending.clear();
}

function resolveWorkerSpec(config) {
  return {
    pythonBin: config.semanticWorkerPython || path.join(toolsDir, ".venv", "bin", "python"),
    scriptPath: config.semanticWorkerScript || path.join(toolsDir, "semantic_worker.py"),
    modelDir: config.semanticModelDir || path.join(toolsDir, "runtime", "siglip2-base-patch16-256"),
  };
}

function ensureWorker(config, meta) {
  if (workerState.proc && workerState.ready) {
    return Promise.resolve();
  }
  if (workerState.startingPromise) {
    return workerState.startingPromise;
  }

  const { pythonBin, scriptPath, modelDir } = resolveWorkerSpec(config);
  if (!scriptPath || !fs.existsSync(scriptPath)) {
    return Promise.reject(new Error("未找到语义编码脚本 semantic_worker.py"));
  }
  if (!modelDir || !fs.existsSync(modelDir)) {
    return Promise.reject(new Error("未找到本地语义模型目录（请确认外接硬盘已挂载）"));
  }

  workerState.startingPromise = new Promise((resolve, reject) => {
    const args = [
      scriptPath,
      "--model-dir",
      modelDir,
      "--idle-timeout",
      String(WORKER_IDLE_TIMEOUT_SEC),
    ];
    const proc = spawn(pythonBin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, PYTHONUNBUFFERED: "1", PYTHONUTF8: "1" },
    });
    workerState.proc = proc;
    workerState.ready = false;
    workerState.stdoutBuf = "";
    workerState.stderrTail = "";

    let settled = false;
    const startupTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        const err = new Error("语义模型启动超时");
        resetWorkerState(err);
        reject(err);
      }
    }, 30000);

    proc.stderr.on("data", (chunk) => {
      workerState.stderrTail = (workerState.stderrTail + chunk.toString("utf8")).slice(-800);
    });

    proc.stdout.on("data", (chunk) => {
      workerState.stdoutBuf += chunk.toString("utf8");
      let nl = workerState.stdoutBuf.indexOf("\n");
      while (nl >= 0) {
        const line = workerState.stdoutBuf.slice(0, nl).trim();
        workerState.stdoutBuf = workerState.stdoutBuf.slice(nl + 1);
        nl = workerState.stdoutBuf.indexOf("\n");
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.ready && !settled) {
          settled = true;
          clearTimeout(startupTimer);
          workerState.ready = true;
          workerState.startingPromise = null;
          resolve();
          continue;
        }
        if (msg.id != null && workerState.pending.has(msg.id)) {
          const waiter = workerState.pending.get(msg.id);
          workerState.pending.delete(msg.id);
          clearTimeout(waiter.timer);
          if (msg.error) {
            waiter.reject(new Error(msg.error));
          } else {
            waiter.resolve(msg);
          }
        }
      }
    });

    proc.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(startupTimer);
        resetWorkerState(err);
        reject(err);
      } else {
        resetWorkerState(err);
      }
    });

    proc.on("exit", (code) => {
      const msg = workerState.stderrTail.trim()
        ? `语义编码进程退出 (${code}): ${workerState.stderrTail.trim().slice(-200)}`
        : `语义编码进程退出 (${code ?? "signal"})`;
      const err = new Error(msg);
      if (!settled) {
        settled = true;
        clearTimeout(startupTimer);
        resetWorkerState(err);
        reject(err);
      } else {
        resetWorkerState(err);
      }
    });
  });

  return workerState.startingPromise;
}

async function encodeQueryText(query, config, meta) {
  const key = query.trim().toLowerCase();
  if (queryVectorCache.has(key)) {
    const cached = queryVectorCache.get(key);
    queryVectorCache.delete(key);
    queryVectorCache.set(key, cached);
    return { vector: cached, cached: true };
  }

  // Optional external HTTP service mode if SEMANTIC_SERVICE_URL is configured
  if (config.semanticServiceUrl) {
    const base = config.semanticServiceUrl.replace(/\/+$/, "");
    const endpoint = new URL(base);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)) {
      throw new Error("语义服务仅支持本机地址");
    }
    const resp = await fetch(`${base}/embed?q=${encodeURIComponent(query)}`, {
      redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) throw new Error(`语义服务返回 ${resp.status}`);
    const data = await resp.json();
    if (!Array.isArray(data.embedding)) throw new Error("语义服务返回向量无效");
    const vec = Float32Array.from(data.embedding);
    cacheQueryVector(key, vec);
    return { vector: vec, cached: false };
  }

  await ensureWorker(config, meta);
  const proc = workerState.proc;
  if (!proc || !proc.stdin.writable) {
    throw new Error("语义编码进程不可用");
  }

  const id = workerState.nextId++;
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      workerState.pending.delete(id);
      reject(new Error("语义编码超时"));
    }, 15000);
    workerState.pending.set(id, { resolve, reject, timer });
    proc.stdin.write(`${JSON.stringify({ id, query })}\n`);
  });

  if (!Array.isArray(result.embedding)) {
    throw new Error("语义编码返回结果无效");
  }
  const vec = Float32Array.from(result.embedding);
  cacheQueryVector(key, vec);
  return { vector: vec, cached: false };
}

function cacheQueryVector(key, vec) {
  if (queryVectorCache.size >= QUERY_CACHE_MAX) {
    const oldest = queryVectorCache.keys().next().value;
    queryVectorCache.delete(oldest);
  }
  queryVectorCache.set(key, vec);
}

process.on("exit", () => {
  try {
    workerState.proc?.kill();
  } catch {
    // ignore
  }
});

/* ---------------- Top-K Vector Search ---------------- */

function searchTopK(index, queryVec, limit, minScore) {
  const { count, dim, vectors, items } = index;
  if (queryVec.length !== dim) {
    throw new Error(`向量维度不匹配（索引 ${dim} vs 查询 ${queryVec.length}）`);
  }
  const lut = getF16Lut();
  const scored = [];

  for (let i = 0; i < count; i += 1) {
    const base = i * dim;
    let dot = 0;
    for (let d = 0; d < dim; d += 1) {
      dot += lut[vectors[base + d]] * queryVec[d];
    }
    if (dot >= minScore) {
      scored.push({ idx: i, score: dot });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  let filtered = scored;
  if (scored.length > 0 && minScore > 0) {
    const adaptiveFloor = Math.max(minScore, scored[0].score * RELATIVE_SCORE_RATIO);
    filtered = scored.filter((hit) => hit.score >= adaptiveFloor);
  }
  const total = filtered.length;
  const top = filtered.slice(0, limit).map((hit) => ({
    ...items[hit.idx],
    score: Math.round(hit.score * 10000) / 10000,
  }));
  return { total, results: top };
}

/* ---------------- HTTP Handler ---------------- */

export async function handleSemanticRequest(req, res, pathname, parsed, config, sendJson) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "仅支持 GET 请求" }, {}, req);
    return true;
  }

  if (pathname === "/api/semantic/status") {
    const status = await getSemanticStatus(config);
    sendJson(res, 200, status, {}, req);
    return true;
  }

  if (pathname === "/api/semantic/search") {
    const q = String(parsed.searchParams.get("q") || "").trim();
    if (!q) {
      sendJson(res, 400, { error: "请输入搜索关键词" }, {}, req);
      return true;
    }
    const limitRaw = Number(parsed.searchParams.get("limit") || 60);
    const limit = Math.max(1, Math.min(200, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 60));
    const minScoreParam = parsed.searchParams.get("minScore");
    const minScoreParsed = minScoreParam !== null && minScoreParam !== "" ? Number(minScoreParam) : NaN;
    const minScore = Number.isFinite(minScoreParsed) ? minScoreParsed : DEFAULT_MIN_SCORE;

    const loaded = await loadVectorIndex(config);
    if (!loaded.available) {
      sendJson(
        res,
        200,
        {
          query: q,
          total: 0,
          limit,
          available: false,
          reason: loaded.reason,
          ...(loaded.error ? { error: loaded.error } : {}),
          results: [],
        },
        {},
        req,
      );
      return true;
    }

    const t0 = performance.now();
    try {
      const { vector } = await encodeQueryText(q, config, loaded.index.meta);
      const { total, results } = searchTopK(loaded.index, vector, limit, minScore);
      const elapsedMs = Math.round(performance.now() - t0);
      sendJson(
        res,
        200,
        {
          query: q,
          total,
          limit,
          indexed: loaded.index.count,
          elapsedMs,
          available: true,
          results,
        },
        {},
        req,
      );
    } catch (err) {
      sendJson(
        res,
        200,
        {
          query: q,
          total: 0,
          limit,
          available: false,
          reason: "worker_error",
          error: "语义搜索失败，请检查本地 Python 环境和模型目录",
          results: [],
        },
        {},
        req,
      );
    }
    return true;
  }

  return false;
}
