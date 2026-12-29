import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { handleFeatureRequest, invalidateFeatureCaches } from "./features.mjs";
import { handleExtendedManageRequest } from "./shares.mjs";
import { handleOcrRequest } from "./ocr.mjs";
import { handleSemanticRequest } from "./semantic.mjs";
import { applyTagCities } from "./tag-cities.mjs";
import { extractUpstreamError, handleManageRequest, listAllSystemTags, runWithConcurrency } from "./manage.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SESSION_COOKIE = "fp_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_FILE = path.join(projectRoot, ".sessions.json");

const ALLOWED_NC_PREFIXES = [
  "/apps/memories/api/days",
  "/apps/memories/api/clusters/",
  "/apps/memories/api/map/",
  "/apps/memories/api/image/preview/",
  "/apps/memories/api/image/info/",
  "/apps/memories/api/stream/",
  "/apps/memories/api/video/livephoto/",
  "/apps/memories/api/folders/sub",
  "/apps/memories/api/config",
  "/ocs/v2.php/cloud/user",
  "/avatar/",
];

// Persistent keep-alive agents to avoid repeated TCP handshakes to Nextcloud
const httpAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 24,
  keepAliveMsecs: 30000,
});
const httpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 24,
  keepAliveMsecs: 30000,
});

function getAgent(urlObj) {
  return urlObj.protocol === "https:" ? httpsAgent : httpAgent;
}

function getTransport(urlObj) {
  return urlObj.protocol === "https:" ? https : http;
}

function getHostHeader(urlObj) {
  return urlObj.hostname === "127.0.0.1" ? "localhost" : urlObj.host;
}

/* ---------------- Runtime Config & Sessions ---------------- */

let cachedEnvFiles = null;
let cachedEnvLoadedAt = 0;
const ENV_CACHE_TTL_MS = 10_000;

function loadEnvFiles() {
  const now = Date.now();
  if (cachedEnvFiles && now - cachedEnvLoadedAt < ENV_CACHE_TTL_MS) {
    return cachedEnvFiles;
  }
  const result = {};
  for (const file of [".env", ".env.local"]) {
    const full = path.join(projectRoot, file);
    if (!fs.existsSync(full)) continue;
    const raw = fs.readFileSync(full, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      result[key] = val;
    }
  }
  cachedEnvFiles = result;
  cachedEnvLoadedAt = now;
  return result;
}

export function getRuntimeConfig() {
  const fileEnv = loadEnvFiles();
  const read = (key, fallback = "") => process.env[key] ?? fileEnv[key] ?? fallback;
  return {
    ncUrl: read("NC_URL", "http://127.0.0.1:8080").replace(/\/+$/, ""),
    ncAdminUrl: read("NC_ADMIN_URL", "http://localhost:8080/apps/memories"),
    ncUsername: read("NC_USERNAME", "").trim(),
    ncPassword: read("NC_PASSWORD", ""),
    legacyIndexUser: read("LEGACY_INDEX_USER", "").trim(),
    ocrDbPath: read("OCR_DB_PATH", "").trim(),
    semanticDbPath: read("SEMANTIC_DB_PATH", "").trim(),
    semanticWorkerPython: read("SEMANTIC_WORKER_PYTHON", "").trim(),
    semanticWorkerScript: read("SEMANTIC_WORKER_SCRIPT", "").trim(),
    semanticModelDir: read("SEMANTIC_MODEL_DIR", "").trim(),
    semanticServiceUrl: read("SEMANTIC_SERVICE_URL", "").trim(),
    duplicatesDbPath: read("DUPLICATES_DB_PATH", "").trim(),
    host: read("HOST", "127.0.0.1"),
    port: Number(read("PORT", "4180")) || 4180,
  };
}

function loadSessions() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return new Map();
    const parsed = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
    const now = Date.now();
    const map = new Map();
    for (const [token, data] of Object.entries(parsed)) {
      if (data && typeof data === "object" && data.expiresAt > now) {
        map.set(token, data);
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

function saveSessions(sessions) {
  try {
    const obj = Object.fromEntries(sessions.entries());
    const tmpFile = `${SESSION_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(obj, null, 2), { mode: 0o600 });
    fs.renameSync(tmpFile, SESSION_FILE);
  } catch {
    // ignore persistence errors
  }
}

const sessions = loadSessions();

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString("utf8");
      if (body.length > maxBytes) {
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendCompressedBuffer(req, res, status, buf, contentType, extraHeaders = {}) {
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    ...extraHeaders,
  };

  if (buf.length >= 1024 && req?.method !== "HEAD") {
    const ae = String(req?.headers?.["accept-encoding"] || "");
    if (ae.includes("br")) {
      zlib.brotliCompress(
        buf,
        { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } },
        (err, compressed) => {
          if (res.writableEnded) return;
          if (err || !compressed) {
            res.writeHead(status, { ...headers, "Content-Length": buf.length });
            res.end(buf);
            return;
          }
          res.writeHead(status, {
            ...headers,
            "Content-Encoding": "br",
            "Content-Length": compressed.length,
            Vary: "Accept-Encoding",
          });
          res.end(compressed);
        },
      );
      return;
    }
    if (ae.includes("gzip")) {
      zlib.gzip(buf, { level: 5 }, (err, compressed) => {
        if (res.writableEnded) return;
        if (err || !compressed) {
          res.writeHead(status, { ...headers, "Content-Length": buf.length });
          res.end(buf);
          return;
        }
        res.writeHead(status, {
          ...headers,
          "Content-Encoding": "gzip",
          "Content-Length": compressed.length,
          Vary: "Accept-Encoding",
        });
        res.end(compressed);
      });
      return;
    }
  }

  res.writeHead(status, {
    ...headers,
    "Content-Length": buf.length,
  });
  res.end(req?.method === "HEAD" ? undefined : buf);
}

function sendJson(res, status, data, extraHeaders = {}, req = null) {
  const buf = Buffer.from(JSON.stringify(data), "utf8");
  sendCompressedBuffer(req, res, status, buf, "application/json; charset=utf-8", extraHeaders);
}

function makeBasicAuth(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

function resolveAuth(req, config) {
  if (config.ncUsername && config.ncPassword) {
    return {
      autoAuth: true,
      authHeader: makeBasicAuth(config.ncUsername, config.ncPassword),
      user: { id: config.ncUsername, displayName: config.ncUsername },
    };
  }
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(token);
    saveSessions(sessions);
    return null;
  }
  // Sliding session renewal when less than half TTL remains
  if (session.expiresAt - Date.now() < SESSION_TTL_MS / 2) {
    session.expiresAt = Date.now() + SESSION_TTL_MS;
    saveSessions(sessions);
  }
  return {
    autoAuth: false,
    token,
    authHeader: session.authHeader,
    user: { id: session.username, displayName: session.displayName },
  };
}

/* ---------------- Upstream Helper ---------------- */

function ncRequest(ncUrl, authHeader, method, ncPathAndQuery, options = {}) {
  const { body = null, headers: extraHeaders = {}, timeout = 25000 } = options;
  return new Promise((resolve, reject) => {
    const target = new URL(ncPathAndQuery, ncUrl);
    const transport = getTransport(target);
    let payloadBuf = null;
    if (body !== null && body !== undefined) {
      payloadBuf = Buffer.isBuffer(body)
        ? body
        : typeof body === "string"
          ? Buffer.from(body, "utf8")
          : Buffer.from(JSON.stringify(body), "utf8");
    }

    const forwardHeaders = {
      Authorization: authHeader,
      "OCS-APIRequest": "true",
      Host: getHostHeader(target),
      "Accept-Language": "zh-CN,zh;q=0.9",
      ...(payloadBuf !== null
        ? {
            "Content-Type":
              typeof body === "object" && !Buffer.isBuffer(body)
                ? "application/json"
                : "application/octet-stream",
            "Content-Length": String(payloadBuf.length),
          }
        : {}),
      ...extraHeaders,
    };

    const req = transport.request(
      target,
      {
        method,
        agent: getAgent(target),
        headers: forwardHeaders,

        timeout,
      },
      (upstream) => {
        const chunks = [];
        upstream.on("data", (c) => chunks.push(c));
        upstream.on("end", () => {
          resolve({
            status: upstream.statusCode || 502,
            headers: upstream.headers,
            buf: Buffer.concat(chunks),
          });
        });
      },
    );

    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error("Upstream request timeout"));
    });

    if (payloadBuf !== null) {
      req.write(payloadBuf);
    }
    req.end();
  });
}

function verifyNextcloudCredentials(ncUrl, username, password) {
  return ncRequest(ncUrl, makeBasicAuth(username, password), "GET", "/ocs/v2.php/cloud/user?format=json", {
    headers: { Accept: "application/json" },
    timeout: 10000,
  })
    .then((res) => {
      if (res.status === 200) {
        try {
          const json = JSON.parse(res.buf.toString("utf8"));
          const userData = json?.ocs?.data;
          return {
            ok: true,
            user: {
              id: userData?.id || username,
              displayName: userData?.["display-name"] || userData?.displayname || username,
            },
          };
        } catch {
          // fall through
        }
      }
      return {
        ok: false,
        status: res.status || 401,
        message:
          res.status === 401
            ? "账号或密码不正确，请重新输入"
            : `连接服务失败（状态码 ${res.status || "未知"}）`,
      };
    })
    .catch((err) => ({
      ok: false,
      status: err?.message?.includes("timeout") ? 504 : 502,
      message: err?.message?.includes("timeout")
        ? "连接超时，请稍后重试"
        : "暂时无法连接到相册服务，请稍后重试",
    }));
}

/* ---------------- LRU Thumbnail Cache + Multipreview Coalescer ---------------- */

class ByteLruCache {
  constructor(maxBytes, maxItems) {
    this.maxBytes = maxBytes;
    this.maxItems = maxItems;
    this.bytes = 0;
    this.map = new Map();
  }

  get(key) {
    const val = this.map.get(key);
    if (!val) return undefined;
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key, val) {
    const size = val.buf.length;
    if (size > this.maxBytes * 0.25) return;
    const prev = this.map.get(key);
    if (prev) {
      this.bytes -= prev.buf.length;
      this.map.delete(key);
    }
    this.map.set(key, val);
    this.bytes += size;

    while (this.bytes > this.maxBytes || this.map.size > this.maxItems) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldest) this.bytes -= oldest.buf.length;
    }
  }

  deleteByPrefix(prefix) {
    for (const [k, v] of this.map.entries()) {
      if (k.startsWith(prefix)) {
        this.bytes -= v.buf.length;
        this.map.delete(k);
      }
    }
  }
}

const thumbCache = new ByteLruCache(80 * 1024 * 1024, 3000);
const clusterCoverCache = new ByteLruCache(20 * 1024 * 1024, 400);
const inFlightThumbs = new Map(); // cacheKey -> Promise<{ buf, contentType } | null>
const batchQueues = new Map(); // userKey -> { timer, items: Map<cacheKey, { fileid, x, y, a, etag, resolves }> }

function parseMultipreviewStream(buf) {
  const out = new Map();
  let off = 0;
  while (off < buf.length) {
    const hdrLen = buf[off];
    off += 1;
    if (!hdrLen || off + hdrLen > buf.length) break;
    let hdr;
    try {
      hdr = JSON.parse(buf.subarray(off, off + hdrLen).toString("utf8"));
    } catch {
      break;
    }
    off += hdrLen;
    const dataLen = Number(hdr.len) || 0;
    if (dataLen <= 0 || off + dataLen > buf.length) break;
    const data = Buffer.from(buf.subarray(off, off + dataLen));
    off += dataLen;
    out.set(String(hdr.reqid), {
      buf: data,
      contentType: String(hdr.type || "image/jpeg"),
    });
  }
  return out;
}

function flushMultipreviewBatch(userKey, ncUrl, authHeader) {
  const queue = batchQueues.get(userKey);
  if (!queue) return;
  if (queue.timer) {
    clearTimeout(queue.timer);
    queue.timer = null;
  }
  batchQueues.delete(userKey);

  const entries = Array.from(queue.items.entries());
  if (entries.length === 0) return;

  const files = entries.map(([, item], idx) => ({
    reqid: String(idx),
    fileid: item.fileid,
    x: item.x,
    y: item.y,
    a: item.a,
  }));

  ncRequest(ncUrl, authHeader, "POST", "/apps/memories/api/image/multipreview", {
    body: { files },
    timeout: 20000,
  })
    .then((res) => {
      const parsed = res.status === 200 ? parseMultipreviewStream(res.buf) : new Map();
      const batchFailed = res.status !== 200;
      entries.forEach(([cacheKey, item], idx) => {
        const hit = parsed.get(String(idx)) || null;
        if (hit && item.etag) {
          thumbCache.set(cacheKey, hit);
        }
        inFlightThumbs.delete(cacheKey);
        for (const resolve of item.resolves) resolve(hit ? hit : batchFailed ? { failed: true } : null);
      });
    })
    .catch(() => {
      entries.forEach(([cacheKey, item]) => {
        inFlightThumbs.delete(cacheKey);
        for (const resolve of item.resolves) resolve({ failed: true });
      });
    });
}

function fetchThumbViaMultipreview(userId, ncUrl, authHeader, { fileid, etag, x, y, a }) {
  const cacheKey = `${userId}:${fileid}:${etag || ""}:${x}:${y}:${a}`;
  if (etag) {
    const cached = thumbCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);
  }

  const existing = inFlightThumbs.get(cacheKey);
  if (existing) return existing;

  const promise = new Promise((resolve) => {
    const userKey = `${userId}@${ncUrl}`;
    let queue = batchQueues.get(userKey);
    if (!queue) {
      queue = { timer: null, items: new Map() };
      batchQueues.set(userKey, queue);
    }

    const queued = queue.items.get(cacheKey);
    if (queued) {
      queued.resolves.push(resolve);
    } else {
      queue.items.set(cacheKey, {
        fileid,
        etag,
        x,
        y,
        a,
        resolves: [resolve],
      });
    }

    if (queue.items.size >= 24) {
      flushMultipreviewBatch(userKey, ncUrl, authHeader);
    } else if (!queue.timer) {
      queue.timer = setTimeout(() => {
        flushMultipreviewBatch(userKey, ncUrl, authHeader);
      }, 12);
    }
  });

  inFlightThumbs.set(cacheKey, promise);
  return promise;
}

function warmPreloadedDaysThumbnails(userId, ncUrl, authHeader, daysList) {
  if (!Array.isArray(daysList)) return;
  const targets = [];
  for (const day of daysList) {
    if (!Array.isArray(day?.detail)) continue;
    for (const p of day.detail) {
      if (p && typeof p.fileid === "number" && p.etag) {
        targets.push({ fileid: p.fileid, etag: String(p.etag) });
        if (targets.length >= 24) break;
      }
    }
    if (targets.length >= 24) break;
  }
  if (targets.length === 0) return;

  for (const t of targets) {
    // Warm 256x256 square grid thumbs (used by both comfortable & compact grids)
    void fetchThumbViaMultipreview(userId, ncUrl, authHeader, {
      fileid: t.fileid,
      etag: t.etag,
      x: 256,
      y: 256,
      a: "0",
    });
  }
}

/* ---------------- Nextcloud Read-Only Proxy ---------------- */

function isAllowedNcPath(pathname) {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (pathname.includes("..") || decoded.includes("..") || decoded.includes("\\")) return false;
  return ALLOWED_NC_PREFIXES.some((prefix) => pathname.startsWith(prefix) && decoded.startsWith(prefix));
}

function isSameOriginWriteRequest(req) {
  const method = String(req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  const host = String(req.headers.host || "").toLowerCase();
  if (!host) return true;
  const origin = req.headers.origin;
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  const referer = req.headers.referer;
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return true;
}

function streamDirectToNextcloud(req, res, parsedTarget, authHeader, cacheInfo = null) {
  const transport = getTransport(parsedTarget);
  const forwardHeaders = {
    Authorization: authHeader,
    "OCS-APIRequest": "true",
    Host: getHostHeader(parsedTarget),
  };

  for (const key of ["range", "if-none-match", "if-modified-since", "accept", "accept-language"]) {
    if (req.headers[key]) forwardHeaders[key] = req.headers[key];
  }
  if (!forwardHeaders["accept-language"]) {
    forwardHeaders["accept-language"] = "zh-CN,zh;q=0.9";
  }

  const upstreamReq = transport.request(
    parsedTarget,
    {
      method: req.method,
      agent: getAgent(parsedTarget),
      headers: forwardHeaders,

      timeout: 30000,
    },
    (upstreamRes) => {
      const headers = {};
      const passthrough = [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "etag",
        "last-modified",
        "content-disposition",
      ];
      for (const h of passthrough) {
        if (upstreamRes.headers[h] !== undefined) {
          headers[h] = upstreamRes.headers[h];
        }
      }

      const isImagePreview =
        parsedTarget.pathname.startsWith("/apps/memories/api/image/preview/") ||
        parsedTarget.pathname.startsWith("/apps/memories/api/clusters/");

      if (isImagePreview && upstreamRes.statusCode === 200) {
        headers["cache-control"] = parsedTarget.searchParams.has("c")
          ? "private, max-age=604800, immutable"
          : "private, max-age=3600";
      } else if (parsedTarget.pathname.startsWith("/apps/memories/api/stream/")) {
        headers["cache-control"] = "private, max-age=86400";
      } else {
        headers["cache-control"] = "no-store";
      }

      const contentLen = Number(upstreamRes.headers["content-length"] || 0);
      const canBufferCache =
        Boolean(cacheInfo) &&
        upstreamRes.statusCode === 200 &&
        req.method === "GET" &&
        contentLen <= 2 * 1024 * 1024;

      if (canBufferCache) {
        const chunks = [];
        let totalBytes = 0;
        let overflowed = false;
        upstreamRes.on("data", (c) => {
          if (overflowed) {
            res.write(c);
            return;
          }
          totalBytes += c.length;
          if (totalBytes > 2 * 1024 * 1024) {
            overflowed = true;
            res.writeHead(200, headers);
            for (const prev of chunks) res.write(prev);
            chunks.length = 0;
            res.write(c);
            return;
          }
          chunks.push(c);
        });
        upstreamRes.on("end", () => {
          if (overflowed) {
            res.end();
            return;
          }
          const buf = Buffer.concat(chunks);
          const contentType = String(upstreamRes.headers["content-type"] || "image/jpeg");
          cacheInfo.store.set(cacheInfo.key, { buf, contentType });
          headers["content-length"] = buf.length;
          res.writeHead(200, headers);
          res.end(buf);
        });
        return;
      }

      res.writeHead(upstreamRes.statusCode || 502, headers);
      upstreamRes.pipe(res);
    },
  );

  upstreamReq.on("timeout", () => {
    upstreamReq.destroy(new Error("Upstream stream timeout"));
  });

  upstreamReq.on("error", (err) => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: `Nextcloud 代理请求失败: ${err.message}` }, {}, req);
    } else {
      res.end();
    }
  });

  req.on("close", () => {
    if (!upstreamReq.destroyed) upstreamReq.destroy();
  });

  upstreamReq.end();
}

async function proxyReadOnlyToNextcloud(req, res, ncPathAndQuery, auth, ncUrl) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "该代理路径仅支持 GET / HEAD 请求" }, {}, req);
    return;
  }

  let parsedTarget;
  let ncOrigin;
  try {
    ncOrigin = new URL(ncUrl).origin;
    // Reject protocol-relative paths like //evil.com/...
    if (!ncPathAndQuery.startsWith("/") || ncPathAndQuery.startsWith("//")) {
      sendJson(res, 403, { error: "非法代理路径" }, {}, req);
      return;
    }
    parsedTarget = new URL(ncPathAndQuery, ncUrl);
  } catch {
    sendJson(res, 400, { error: "无效代理路径" }, {}, req);
    return;
  }
  if (parsedTarget.origin !== ncOrigin || !isAllowedNcPath(parsedTarget.pathname)) {
    sendJson(res, 403, { error: `路径未在白名单内: ${parsedTarget.pathname}` }, {}, req);
    return;
  }

  // Fast path 1: Small image previews -> LRU cache + multipreview coalescer
  const previewMatch = parsedTarget.pathname.match(/^\/apps\/memories\/api\/image\/preview\/(\d+)$/);
  if (previewMatch && req.method === "GET") {
    const fileid = Number(previewMatch[1]);
    const x = Number(parsedTarget.searchParams.get("x") || "0");
    const y = Number(parsedTarget.searchParams.get("y") || "0");
    const a = parsedTarget.searchParams.get("a") === "1" ? "1" : "0";
    const etag = parsedTarget.searchParams.get("c") || "";

    if (fileid > 0 && x > 0 && y > 0 && x <= 512 && y <= 512) {
      const cacheKey = `${auth.user.id}:${fileid}:${etag}:${x}:${y}:${a}`;
      const hit = await fetchThumbViaMultipreview(auth.user.id, ncUrl, auth.authHeader, {
        fileid,
        etag,
        x,
        y,
        a,
      });
      if (hit && hit.failed) {
        // Avoid 24x fallback stampede when upstream multipreview itself is failing
        if (!res.writableEnded) {
          res.writeHead(502, { "Cache-Control": "no-store" });
          res.end();
        }
        return;
      }
      if (hit) {
        if (res.writableEnded) return;
        res.writeHead(200, {
          "Content-Type": hit.contentType,
          "Content-Length": hit.buf.length,
          "Cache-Control": etag ? "private, max-age=604800, immutable" : "private, max-age=3600",
        });
        res.end(hit.buf);
        return;
      }
      // Fallback to single upstream preview (and store in cache if etag present)
      streamDirectToNextcloud(
        req,
        res,
        parsedTarget,
        auth.authHeader,
        etag ? { store: thumbCache, key: cacheKey } : null,
      );
      return;
    }
  }

  // Fast path 2: Recognize / cluster cover previews -> short server LRU cache (invalidated on set-cover)
  const clusterPreviewMatch = parsedTarget.pathname.match(
    /^\/apps\/memories\/api\/clusters\/(recognize|tags|places|albums)\/preview$/,
  );
  if (clusterPreviewMatch && req.method === "GET") {
    const backend = clusterPreviewMatch[1];
    const name = parsedTarget.searchParams.get("name") || "";
    const cover = parsedTarget.searchParams.get("cover") || "";
    const etag = parsedTarget.searchParams.get("c") || "";
    const v = parsedTarget.searchParams.get("v") || "";
    const cacheKey = `${auth.user.id}:${backend}:${name}:${cover}:${etag}:${v}`;
    const cached = clusterCoverCache.get(cacheKey);
    if (cached) {
      res.writeHead(200, {
        "Content-Type": cached.contentType,
        "Content-Length": cached.buf.length,
        "Cache-Control":
          cover || etag ? "private, max-age=604800, immutable" : "private, max-age=3600",
      });
      res.end(cached.buf);
      return;
    }
    streamDirectToNextcloud(req, res, parsedTarget, auth.authHeader, {
      store: clusterCoverCache,
      key: cacheKey,
    });
    return;
  }

  // Fast path 3: JSON metadata APIs (days, clusters, map) -> gzip/brotli compress + warm first-screen thumbs
  const isCompressibleJson =
    req.method === "GET" &&
    (parsedTarget.pathname === "/apps/memories/api/days" ||
      parsedTarget.pathname.startsWith("/apps/memories/api/days/") ||
      parsedTarget.pathname.startsWith("/apps/memories/api/clusters/") ||
      parsedTarget.pathname.startsWith("/apps/memories/api/map/") ||
      parsedTarget.pathname.startsWith("/apps/memories/api/image/info/"));

  if (isCompressibleJson) {
    try {
      const upstream = await ncRequest(ncUrl, auth.authHeader, "GET", ncPathAndQuery);
      const ct = String(upstream.headers["content-type"] || "application/json; charset=utf-8");
      if (upstream.status === 200 && parsedTarget.pathname === "/apps/memories/api/days") {
        try {
          const parsedDays = JSON.parse(upstream.buf.toString("utf8"));
          warmPreloadedDaysThumbnails(auth.user.id, ncUrl, auth.authHeader, parsedDays);
        } catch {
          // ignore warm errors
        }
      }
      const body = upstream.status === 200 && parsedTarget.pathname === "/apps/memories/api/clusters/tags"
        ? applyTagCities(upstream.buf)
        : upstream.buf;
      sendCompressedBuffer(req, res, upstream.status, body, ct);
    } catch (err) {
      sendJson(res, 502, { error: `Nextcloud 代理请求失败: ${err.message}` }, {}, req);
    }
    return;
  }

  streamDirectToNextcloud(req, res, parsedTarget, auth.authHeader);
}

/* ---------------- Main API Router ---------------- */

/**
 * Shared Connect/Node middleware for /api/*
 * Returns true if handled, false otherwise.
 */
export async function handleApiRequest(req, res) {
  const rawUrl = req.url || "/";
  const parsed = new URL(rawUrl, "http://localhost");
  const pathname = parsed.pathname;

  if (!pathname.startsWith("/api/")) return false;

  if (!isSameOriginWriteRequest(req)) {
    sendJson(res, 403, { error: "跨站写请求已被拒绝" }, {}, req);
    return true;
  }

  const config = getRuntimeConfig();

  if (pathname === "/api/health" && req.method === "GET") {
    sendJson(res, 200, { ok: true, mode: "family-photos" }, {}, req);
    return true;
  }

  if (pathname === "/api/auth/session" && req.method === "GET") {
    const auth = resolveAuth(req, config);
    if (!auth) {
      sendJson(
        res,
        200,
        {
          authenticated: false,
          autoAuth: false,
          user: null,
          adminUrl: config.ncAdminUrl,
        },
        {},
        req,
      );
      return true;
    }
    sendJson(
      res,
      200,
      {
        authenticated: true,
        autoAuth: auth.autoAuth,
        user: auth.user,
        adminUrl: config.ncAdminUrl,
      },
      {},
      req,
    );
    return true;
  }

  // Combined bootstrap endpoint: session + initial days in 1 round-trip + proactive thumbnail warm
  if (pathname === "/api/bootstrap" && req.method === "GET") {
    const auth = resolveAuth(req, config);
    if (!auth) {
      sendJson(
        res,
        200,
        {
          session: {
            authenticated: false,
            autoAuth: false,
            user: null,
            adminUrl: config.ncAdminUrl,
          },
          days: null,
        },
        {},
        req,
      );
      return true;
    }

    const sessionPayload = {
      authenticated: true,
      autoAuth: auth.autoAuth,
      user: auth.user,
      adminUrl: config.ncAdminUrl,
    };

    const includeDays = parsed.searchParams.get("days") !== "0";
    if (!includeDays) {
      sendJson(res, 200, { session: sessionPayload, days: null }, {}, req);
      return true;
    }

    const qs = new URLSearchParams();
    for (const key of ["fav", "vid", "albums", "places", "tags", "recognize"]) {
      const val = parsed.searchParams.get(key);
      if (val) qs.set(key, val);
    }
    const qStr = qs.toString();
    const daysPath = `/apps/memories/api/days${qStr ? `?${qStr}` : ""}`;

    try {
      const daysRes = await ncRequest(config.ncUrl, auth.authHeader, "GET", daysPath);
      if (daysRes.status === 200) {
        const days = JSON.parse(daysRes.buf.toString("utf8"));
        warmPreloadedDaysThumbnails(auth.user.id, config.ncUrl, auth.authHeader, days);
        sendJson(res, 200, { session: sessionPayload, days }, {}, req);
        return true;
      }
      sendJson(res, 200, { session: sessionPayload, days: null }, {}, req);
    } catch {
      sendJson(res, 200, { session: sessionPayload, days: null }, {}, req);
    }
    return true;
  }

  if (pathname === "/api/auth/login" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const username = String(body.username || "").trim();
      const password = String(body.password || "");
      if (!username || !password) {
        sendJson(res, 400, { error: "请输入账号和密码" }, {}, req);
        return true;
      }

      const verified = await verifyNextcloudCredentials(config.ncUrl, username, password);
      if (!verified.ok) {
        sendJson(res, verified.status || 401, { error: verified.message }, {}, req);
        return true;
      }

      const token = crypto.randomBytes(32).toString("hex");
      sessions.set(token, {
        username: verified.user.id,
        displayName: verified.user.displayName,
        authHeader: makeBasicAuth(username, password),
        createdAt: Date.now(),
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      saveSessions(sessions);

      const maxAge = Math.floor(SESSION_TTL_MS / 1000);
      const isHttps = Boolean(req.socket?.encrypted) || req.headers["x-forwarded-proto"] === "https";
      const securePart = isHttps ? "; Secure" : "";
      sendJson(
        res,
        200,
        {
          authenticated: true,
          autoAuth: false,
          user: verified.user,
          adminUrl: config.ncAdminUrl,
        },
        {
          "Set-Cookie": `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${securePart}`,
        },
        req,
      );
      return true;
    } catch (err) {
      sendJson(res, 400, { error: err.message || "请求格式错误" }, {}, req);
      return true;
    }
  }

  if (pathname === "/api/auth/logout" && req.method === "POST") {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE]) {
      sessions.delete(cookies[SESSION_COOKIE]);
      saveSessions(sessions);
    }
    const isHttps = Boolean(req.socket?.encrypted) || req.headers["x-forwarded-proto"] === "https";
    const securePart = isHttps ? "; Secure" : "";
    sendJson(
      res,
      200,
      { ok: true },
      {
        "Set-Cookie": `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${securePart}`,
      },
      req,
    );
    return true;
  }

  if (pathname === "/api/ocr/status" || pathname === "/api/ocr/search") {
    const auth = resolveAuth(req, config);
    if (!auth) {
      sendJson(res, 401, { error: "请先登录" }, {}, req);
      return true;
    }
    config.indexUser = auth.user.id;
    const handled = await handleOcrRequest(req, res, pathname, parsed, config, sendJson);
    if (handled) return true;
  }

  if (pathname === "/api/semantic/status" || pathname === "/api/semantic/search") {
    const auth = resolveAuth(req, config);
    if (!auth) {
      sendJson(res, 401, { error: "请先登录" }, {}, req);
      return true;
    }
    config.indexUser = auth.user.id;
    const handled = await handleSemanticRequest(req, res, pathname, parsed, config, sendJson);
    if (handled) return true;
  }

  if (
    pathname.startsWith("/api/insights/") ||
    pathname.startsWith("/api/duplicates/") ||
    pathname === "/api/recent-added"
  ) {
    const auth = resolveAuth(req, config);
    if (!auth) {
      sendJson(res, 401, { error: "请先登录" }, {}, req);
      return true;
    }
    config.indexUser = auth.user.id;
    const handled = await handleFeatureRequest(req, res, pathname, parsed, auth, config, {
      sendJson,
      readJsonBody,
      ncRequest,
      runWithConcurrency,
      listAllSystemTags: (ncUrl, authHeader) => listAllSystemTags(ncUrl, authHeader, ncRequest),
      extractUpstreamError,
    });
    if (handled) return true;
    sendJson(res, 404, { error: "Feature API route not found" }, {}, req);
    return true;
  }

  if (pathname.startsWith("/api/manage/")) {
    const auth = resolveAuth(req, config);
    if (!auth) {
      sendJson(res, 401, { error: "请先登录" }, {}, req);
      return true;
    }
    config.indexUser = auth.user.id;
    const featureHelpers = {
      sendJson,
      readJsonBody,
      ncRequest,
      runWithConcurrency,
      listAllSystemTags: (ncUrl, authHeader) => listAllSystemTags(ncUrl, authHeader, ncRequest),
      extractUpstreamError,
      streamDirectToNextcloud,
    };
    const handled =
      (await handleManageRequest(req, res, pathname, auth, config, { ncRequest, readJsonBody, sendJson, thumbCache, clusterCoverCache })) ||
      (await handleExtendedManageRequest(req, res, pathname, auth, config, featureHelpers)) ||
      (await handleFeatureRequest(req, res, pathname, parsed, auth, config, featureHelpers));
    if (handled) return true;
    sendJson(res, 404, { error: "Management API route not found" }, {}, req);
    return true;
  }

  if (pathname.startsWith("/api/nc/")) {
    const auth = resolveAuth(req, config);
    if (!auth) {
      sendJson(res, 401, { error: "请先登录" }, {}, req);
      return true;
    }
    const ncPathAndQuery = pathname.slice("/api/nc".length) + parsed.search;
    await proxyReadOnlyToNextcloud(req, res, ncPathAndQuery, auth, config.ncUrl);
    return true;
  }

  sendJson(res, 404, { error: "API route not found" }, {}, req);
  return true;
}
