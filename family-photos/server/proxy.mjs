import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { handleFeatureRequest, invalidateFeatureCaches, removeDeletedFromDuplicateIndex } from "./features.mjs";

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
  rejectUnauthorized: false,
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

function loadEnvFiles() {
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
    ocrDbPath: read("OCR_DB_PATH", "").trim(),
    duplicatesDbPath: read("DUPLICATES_DB_PATH", "").trim(),
    host: read("HOST", "0.0.0.0"),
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
    fs.writeFileSync(SESSION_FILE, JSON.stringify(obj, null, 2), { mode: 0o600 });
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

  if (buf.length >= 1024) {
    const ae = String(req?.headers?.["accept-encoding"] || "");
    if (ae.includes("br")) {
      const compressed = zlib.brotliCompressSync(buf, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      });
      res.writeHead(status, {
        ...headers,
        "Content-Encoding": "br",
        "Content-Length": compressed.length,
        Vary: "Accept-Encoding",
      });
      res.end(req?.method === "HEAD" ? undefined : compressed);
      return;
    }
    if (ae.includes("gzip")) {
      const compressed = zlib.gzipSync(buf, { level: 5 });
      res.writeHead(status, {
        ...headers,
        "Content-Encoding": "gzip",
        "Content-Length": compressed.length,
        Vary: "Accept-Encoding",
      });
      res.end(req?.method === "HEAD" ? undefined : compressed);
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
        rejectUnauthorized: false,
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
      entries.forEach(([cacheKey, item], idx) => {
        const hit = parsed.get(String(idx)) || null;
        if (hit && item.etag) {
          thumbCache.set(cacheKey, hit);
        }
        inFlightThumbs.delete(cacheKey);
        for (const resolve of item.resolves) resolve(hit);
      });
    })
    .catch(() => {
      entries.forEach(([cacheKey, item]) => {
        inFlightThumbs.delete(cacheKey);
        for (const resolve of item.resolves) resolve(null);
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
  if (pathname.includes("..")) return false;
  return ALLOWED_NC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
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
      rejectUnauthorized: false,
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

      if (cacheInfo && upstreamRes.statusCode === 200 && req.method === "GET") {
        const chunks = [];
        upstreamRes.on("data", (c) => chunks.push(c));
        upstreamRes.on("end", () => {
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

  const parsedTarget = new URL(ncPathAndQuery, ncUrl);
  if (!isAllowedNcPath(parsedTarget.pathname)) {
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
      sendCompressedBuffer(req, res, upstream.status, upstream.buf, ct);
    } catch (err) {
      sendJson(res, 502, { error: `Nextcloud 代理请求失败: ${err.message}` }, {}, req);
    }
    return;
  }

  streamDirectToNextcloud(req, res, parsedTarget, auth.authHeader);
}

/* ---------------- SystemTags WebDAV & Management Helpers ---------------- */

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(str) {
  return String(str)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseSystemTagsPropfindXml(xml) {
  const tags = [];
  const responseRe = /<d:response>([\s\S]*?)<\/d:response>/gi;
  let match;
  while ((match = responseRe.exec(xml)) !== null) {
    const block = match[1];
    const idMatch = block.match(/<oc:id>(\d+)<\/oc:id>/i);
    const nameMatch = block.match(/<oc:display-name>([\s\S]*?)<\/oc:display-name>/i);
    if (!idMatch || !nameMatch) continue;
    const id = Number(idMatch[1]);
    const name = unescapeXml(nameMatch[1]).trim();
    if (!id || !name) continue;
    const visMatch = block.match(/<oc:user-visible>([\s\S]*?)<\/oc:user-visible>/i);
    const assignMatch = block.match(/<oc:user-assignable>([\s\S]*?)<\/oc:user-assignable>/i);
    const userVisible = visMatch ? visMatch[1].trim() !== "false" && visMatch[1].trim() !== "0" : true;
    const userAssignable = assignMatch
      ? assignMatch[1].trim() !== "false" && assignMatch[1].trim() !== "0"
      : true;
    tags.push({ id, name, userVisible, userAssignable });
  }
  return tags;
}

async function listAllSystemTags(ncUrl, authHeader) {
  const propfindBody =
    '<?xml version="1.0"?>' +
    '<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">' +
    "<d:prop><oc:id/><oc:display-name/><oc:user-visible/><oc:user-assignable/></d:prop>" +
    "</d:propfind>";
  const res = await ncRequest(ncUrl, authHeader, "PROPFIND", "/remote.php/dav/systemtags", {
    body: propfindBody,
    headers: { "Content-Type": "application/xml; charset=utf-8", Depth: "1" },
  });
  if (res.status !== 207 && res.status !== 200) {
    throw new Error(`读取系统标签失败 (${res.status})`);
  }
  return parseSystemTagsPropfindXml(res.buf.toString("utf8"));
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

function extractUpstreamError(res, fallback) {
  try {
    const j = JSON.parse(res.buf.toString("utf8"));
    return j.message || j.error || fallback;
  } catch {
    return fallback;
  }
}

async function isConfirmedMissingPhoto(response, fileid, auth, config) {
  const missingMessage = new RegExp(`^file not found(?: \\(${fileid}\\))?[.!]?$`, "i");
  const isFileNotFound = (result) =>
    result.status === 404 &&
    missingMessage.test(String(extractUpstreamError(result, "")).trim());
  if (!isFileNotFound(response)) return false;
  const info = await ncRequest(
    config.ncUrl,
    auth.authHeader,
    "GET",
    `/apps/memories/api/image/info/${fileid}`,
  );
  return isFileNotFound(info);
}

async function handleManageRequest(req, res, pathname, auth, config) {
  // 1. GET /api/manage/tags/all — list all system tags (including newly created 0-photo tags)
  if (pathname === "/api/manage/tags/all" && req.method === "GET") {
    try {
      const tags = await listAllSystemTags(config.ncUrl, auth.authHeader);
      const visible = tags
        .filter((t) => t.userVisible && t.userAssignable)
        .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
      sendJson(res, 200, visible, {}, req);
    } catch (err) {
      sendJson(res, 502, { error: err.message || "读取标签列表失败" }, {}, req);
    }
    return true;
  }

  // 2. POST /api/manage/tags — create a new system tag (or return existing on 409)
  if (pathname === "/api/manage/tags" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const name = String(body.name || "").trim();
      if (!name || name.length > 100) {
        sendJson(res, 400, { error: "标签名称不能为空且不超过 100 字" }, {}, req);
        return true;
      }

      const createRes = await ncRequest(config.ncUrl, auth.authHeader, "POST", "/remote.php/dav/systemtags", {
        body: { name, userVisible: true, userAssignable: true },
      });

      if (createRes.status === 201 || createRes.status === 200) {
        const loc = String(createRes.headers["content-location"] || createRes.headers.location || "");
        const m = loc.match(/\/(\d+)\/?$/);
        let id = m ? Number(m[1]) : 0;
        if (!id) {
          const all = await listAllSystemTags(config.ncUrl, auth.authHeader);
          const found = all.find((t) => t.name === name);
          id = found?.id || 0;
        }
        sendJson(res, 201, { id, name, existed: false }, {}, req);
        return true;
      }

      if (createRes.status === 409) {
        const all = await listAllSystemTags(config.ncUrl, auth.authHeader);
        const found = all.find((t) => t.name.toLowerCase() === name.toLowerCase());
        if (found) {
          sendJson(res, 200, { id: found.id, name: found.name, existed: true }, {}, req);
          return true;
        }
      }

      sendJson(
        res,
        createRes.status || 502,
        { error: extractUpstreamError(createRes, `创建标签失败 (${createRes.status})`) },
        {},
        req,
      );
    } catch (err) {
      sendJson(res, 400, { error: err.message || "创建标签失败" }, {}, req);
    }
    return true;
  }

  // 3. PATCH /api/manage/tags/:id — rename tag
  const tagIdMatch = pathname.match(/^\/api\/manage\/tags\/(\d+)$/);
  if (tagIdMatch && req.method === "PATCH") {
    const tagId = Number(tagIdMatch[1]);
    try {
      const body = await readJsonBody(req);
      const name = String(body.name || "").trim();
      if (!name || name.length > 100) {
        sendJson(res, 400, { error: "标签名称不能为空且不超过 100 字" }, {}, req);
        return true;
      }
      const xml =
        '<?xml version="1.0"?>' +
        '<d:propertyupdate xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">' +
        `<d:set><d:prop><oc:display-name>${escapeXml(name)}</oc:display-name></d:prop></d:set>` +
        "</d:propertyupdate>";
      const patchRes = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "PROPPATCH",
        `/remote.php/dav/systemtags/${tagId}`,
        {
          body: xml,
          headers: { "Content-Type": "application/xml; charset=utf-8" },
        },
      );
      if (patchRes.status === 200 || patchRes.status === 204 || patchRes.status === 207) {
        const text = patchRes.buf.toString("utf8");
        if (patchRes.status === 207 && /HTTP\/1\.1 (403|409|400|500)/i.test(text)) {
          const msg = /409/.test(text)
            ? "已存在同名标签"
            : /403/.test(text)
              ? "当前账号没有重命名标签的权限"
              : "重命名标签失败";
          sendJson(res, /409/.test(text) ? 409 : 403, { error: msg }, {}, req);
          return true;
        }
        sendJson(res, 200, { ok: true, id: tagId, name }, {}, req);
        return true;
      }
      sendJson(
        res,
        patchRes.status || 502,
        { error: extractUpstreamError(patchRes, `重命名标签失败 (${patchRes.status})`) },
        {},
        req,
      );
    } catch (err) {
      sendJson(res, 400, { error: err.message || "重命名标签失败" }, {}, req);
    }
    return true;
  }

  // 4. DELETE /api/manage/tags/:id — delete tag globally
  if (tagIdMatch && req.method === "DELETE") {
    const tagId = Number(tagIdMatch[1]);
    try {
      const delRes = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "DELETE",
        `/remote.php/dav/systemtags/${tagId}`,
      );
      if (delRes.status === 200 || delRes.status === 204 || delRes.status === 404) {
        sendJson(res, 200, { ok: true, id: tagId }, {}, req);
        return true;
      }
      sendJson(
        res,
        delRes.status || 502,
        { error: extractUpstreamError(delRes, `删除标签失败 (${delRes.status})`) },
        {},
        req,
      );
    } catch (err) {
      sendJson(res, 502, { error: err.message || "删除标签失败" }, {}, req);
    }
    return true;
  }

  // 5. PATCH /api/manage/photos/:fileid/tags — add/remove tags on one photo
  const photoTagMatch = pathname.match(/^\/api\/manage\/photos\/(\d+)\/tags$/);
  if (photoTagMatch && req.method === "PATCH") {
    const fileid = Number(photoTagMatch[1]);
    try {
      const body = await readJsonBody(req);
      const add = Array.isArray(body.add)
        ? body.add.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];
      const remove = Array.isArray(body.remove)
        ? body.remove.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];

      const patchRes = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "PATCH",
        `/apps/memories/api/tags/set/${fileid}`,
        { body: { add, remove } },
      );

      if (patchRes.status >= 200 && patchRes.status < 300) {
        sendJson(res, 200, { ok: true, fileid }, {}, req);
        return true;
      }
      sendJson(
        res,
        patchRes.status || 502,
        { error: extractUpstreamError(patchRes, `更新照片标签失败 (${patchRes.status})`) },
        {},
        req,
      );
    } catch (err) {
      sendJson(res, 400, { error: err.message || "更新照片标签失败" }, {}, req);
    }
    return true;
  }

  // 6. POST /api/manage/photos/tags/batch — batch add/remove tags on multiple photos
  if (pathname === "/api/manage/photos/tags/batch" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const rawIds = Array.isArray(body.fileids) ? body.fileids : [];
      const fileids = Array.from(
        new Set(rawIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
      ).slice(0, 500);
      const add = Array.isArray(body.add)
        ? body.add.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];
      const remove = Array.isArray(body.remove)
        ? body.remove.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];

      if (fileids.length === 0) {
        sendJson(res, 400, { error: "请选择至少一张照片" }, {}, req);
        return true;
      }
      if (add.length === 0 && remove.length === 0) {
        sendJson(res, 200, { ok: true, succeeded: fileids, failed: [] }, {}, req);
        return true;
      }

      const succeeded = [];
      const failed = [];
      await runWithConcurrency(fileids, 6, async (fileid) => {
        try {
          const r = await ncRequest(
            config.ncUrl,
            auth.authHeader,
            "PATCH",
            `/apps/memories/api/tags/set/${fileid}`,
            { body: { add, remove } },
          );
          if (r.status >= 200 && r.status < 300) {
            succeeded.push(fileid);
          } else {
            failed.push({
              fileid,
              error: extractUpstreamError(r, `HTTP ${r.status}`),
            });
          }
        } catch (e) {
          failed.push({ fileid, error: e.message || "网络错误" });
        }
      });

      sendJson(res, 200, { ok: failed.length === 0, succeeded, failed }, {}, req);
    } catch (err) {
      sendJson(res, 400, { error: err.message || "批量修改标签失败" }, {}, req);
    }
    return true;
  }

  // 7. POST /api/manage/photos/tags/inspect — aggregate current tags across selected photos
  if (pathname === "/api/manage/photos/tags/inspect" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const rawIds = Array.isArray(body.fileids) ? body.fileids : [];
      const fileids = Array.from(
        new Set(rawIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
      ).slice(0, 120);

      const tagCounts = new Map(); // id -> { id, name, count }
      await runWithConcurrency(fileids, 8, async (fileid) => {
        try {
          const r = await ncRequest(
            config.ncUrl,
            auth.authHeader,
            "GET",
            `/apps/memories/api/image/info/${fileid}?tags=1`,
          );
          if (r.status !== 200) return;
          const info = JSON.parse(r.buf.toString("utf8"));
          const rawTags = info?.tags;
          if (rawTags && typeof rawTags === "object" && !Array.isArray(rawTags)) {
            for (const [idStr, name] of Object.entries(rawTags)) {
              const id = Number(idStr);
              if (!id || typeof name !== "string") continue;
              const prev = tagCounts.get(id);
              if (prev) prev.count += 1;
              else tagCounts.set(id, { id, name, count: 1 });
            }
          }
        } catch {
          // ignore individual failure
        }
      });

      const tags = Array.from(tagCounts.values()).sort(
        (a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"),
      );
      sendJson(res, 200, { tags, inspectedCount: fileids.length }, {}, req);
    } catch (err) {
      sendJson(res, 400, { error: err.message || "读取选中照片标签失败" }, {}, req);
    }
    return true;
  }

  // 8. POST /api/manage/covers/set — manually set cover for recognize (person) or tags
  if (pathname === "/api/manage/covers/set" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const backend = String(body.backend || "");
      const name = String(body.name || "").trim();
      const fileid = Number(body.fileid);

      if ((backend !== "recognize" && backend !== "tags") || !name || !Number.isInteger(fileid) || fileid <= 0) {
        sendJson(res, 400, { error: "参数无效：需要指定有效的人物/标签和照片" }, {}, req);
        return true;
      }

      const setRes = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "POST",
        `/apps/memories/api/clusters/${backend}/set-cover`,
        { body: { name, fileid } },
      );

      if (setRes.status >= 200 && setRes.status < 300) {
        clusterCoverCache.deleteByPrefix(`${auth.user.id}:${backend}:`);
        sendJson(res, 200, { ok: true, backend, name, fileid }, {}, req);
        return true;
      }

      sendJson(
        res,
        setRes.status || 502,
        { error: extractUpstreamError(setRes, `设置封面失败 (${setRes.status})`) },
        {},
        req,
      );
    } catch (err) {
      sendJson(res, 400, { error: err.message || "设置封面失败" }, {}, req);
    }
    return true;
  }

  // 9. DELETE /api/manage/photos/:fileid — move single photo/video to Nextcloud Trashbin
  const deletePhotoMatch = pathname.match(/^\/api\/manage\/photos\/(\d+)$/);
  if (deletePhotoMatch && req.method === "DELETE") {
    const fileid = Number(deletePhotoMatch[1]);
    try {
      const delRes = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "DELETE",
        `/apps/memories/api/image/delete/${fileid}`,
      );
      if (delRes.status >= 200 && delRes.status < 300) {
        thumbCache.deleteByPrefix(`${auth.user.id}:${fileid}:`);
        invalidateFeatureCaches(auth.user.id);
        const indexWarning = await removeDeletedFromDuplicateIndex(config, [fileid]);
        sendJson(res, 200, { ok: true, fileid, indexWarning }, {}, req);
        return true;
      }
      sendJson(
        res,
        delRes.status || 502,
        { error: extractUpstreamError(delRes, `删除照片失败 (${delRes.status})`) },
        {},
        req,
      );
    } catch (err) {
      sendJson(res, 502, { error: err.message || "删除照片失败" }, {}, req);
    }
    return true;
  }

  // 10. POST /api/manage/photos/delete/batch — batch move photos/videos to Nextcloud Trashbin
  if (pathname === "/api/manage/photos/delete/batch" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const rawIds = Array.isArray(body.fileids) ? body.fileids : [];
      const fileids = Array.from(
        new Set(rawIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
      ).slice(0, 500);

      if (fileids.length === 0) {
        sendJson(res, 400, { error: "请选择至少一项要删除的照片或视频" }, {}, req);
        return true;
      }

      if (body.retainedFileId !== undefined) {
        const retainedFileId = Number(body.retainedFileId);
        if (!Number.isSafeInteger(retainedFileId) || retainedFileId <= 0 || fileids.includes(retainedFileId)) {
          sendJson(res, 400, { error: "保留照片参数无效" }, {}, req);
          return true;
        }
        const retained = await ncRequest(
          config.ncUrl, auth.authHeader, "GET", `/apps/memories/api/image/info/${retainedFileId}`,
        );
        if (retained.status < 200 || retained.status >= 300) {
          if (await isConfirmedMissingPhoto(retained, retainedFileId, auth, config)) {
            const indexWarning = await removeDeletedFromDuplicateIndex(config, [retainedFileId]);
            sendJson(res, 409, { error: indexWarning || "原保留照片已不存在，索引已更新，请刷新重复项目后重试" }, {}, req);
          } else {
            sendJson(res, 409, { error: "无法确认保留照片存在，本次未执行合并，请稍后重试" }, {}, req);
          }
          return true;
        }
      }

      const succeeded = [];
      const alreadyMissing = [];
      const failed = [];
      await runWithConcurrency(fileids, 4, async (fileid) => {
        try {
          const r = await ncRequest(
            config.ncUrl,
            auth.authHeader,
            "DELETE",
            `/apps/memories/api/image/delete/${fileid}`,
          );
          if (r.status >= 200 && r.status < 300) {
            thumbCache.deleteByPrefix(`${auth.user.id}:${fileid}:`);
            succeeded.push(fileid);
          } else if (body.retainedFileId !== undefined && await isConfirmedMissingPhoto(r, fileid, auth, config)) {
            thumbCache.deleteByPrefix(`${auth.user.id}:${fileid}:`);
            alreadyMissing.push(fileid);
          } else {
            failed.push({
              fileid,
              error: extractUpstreamError(r, `HTTP ${r.status}`),
            });
          }
        } catch (e) {
          failed.push({ fileid, error: e.message || "网络错误" });
        }
      });

      const removed = [...succeeded, ...alreadyMissing];
      const indexWarning = await removeDeletedFromDuplicateIndex(config, removed);
      if (removed.length > 0) invalidateFeatureCaches(auth.user.id);
      sendJson(res, 200, { ok: failed.length === 0, succeeded, alreadyMissing, failed, indexWarning }, {}, req);
    } catch (err) {
      sendJson(res, 400, { error: err.message || "批量删除照片失败" }, {}, req);
    }
    return true;
  }

  return false;
}

/* ---------------- Local OCR Full-Text Search ---------------- */

const DEFAULT_OCR_DB_CANDIDATES = [
  path.join(projectRoot, "data", "ocr_index.db"),
  path.resolve(projectRoot, "..", "ai-tagger", "ocr_index.db"),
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
  let entry = ocrDbHandles.get(dbPath);
  if (!entry) {
    try {
      const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      entry = { db };
      ocrDbHandles.set(dbPath, entry);
    } catch (err) {
      return { available: false, reason: "open_failed", error: err?.message || String(err) };
    }
  }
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

async function handleOcrRequest(req, res, pathname, parsed, config) {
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
    sendJson(
      res,
      200,
      { ok: true },
      {
        "Set-Cookie": `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`,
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
    const handled = await handleOcrRequest(req, res, pathname, parsed, config);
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
    const handled = await handleFeatureRequest(req, res, pathname, parsed, auth, config, {
      sendJson,
      readJsonBody,
      ncRequest,
      runWithConcurrency,
      listAllSystemTags,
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
    const handled =
      (await handleManageRequest(req, res, pathname, auth, config)) ||
      (await handleFeatureRequest(req, res, pathname, parsed, auth, config, {
        sendJson,
        readJsonBody,
        ncRequest,
        runWithConcurrency,
        listAllSystemTags,
        extractUpstreamError,
      }));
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
