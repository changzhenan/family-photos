import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString("utf8");
      if (body.length > 64 * 1024) {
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

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function makeBasicAuth(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

function verifyNextcloudCredentials(ncUrl, username, password) {
  return new Promise((resolve) => {
    const target = new URL("/ocs/v2.php/cloud/user?format=json", ncUrl);
    const transport = target.protocol === "https:" ? https : http;
    const req = transport.request(
      target,
      {
        method: "GET",
        headers: {
          Authorization: makeBasicAuth(username, password),
          "OCS-APIRequest": "true",
          Accept: "application/json",
          Host: target.hostname === "127.0.0.1" ? "localhost" : target.host,
        },
        rejectUnauthorized: false,
        timeout: 10000,
      },
      (upstream) => {
        let raw = "";
        upstream.on("data", (c) => {
          raw += c.toString("utf8");
        });
        upstream.on("end", () => {
          if (upstream.statusCode === 200) {
            try {
              const json = JSON.parse(raw);
              const userData = json?.ocs?.data;
              resolve({
                ok: true,
                user: {
                  id: userData?.id || username,
                  displayName: userData?.["display-name"] || userData?.displayname || username,
                },
              });
              return;
            } catch {
              // fall through
            }
          }
          resolve({
            ok: false,
            status: upstream.statusCode || 401,
            message:
              upstream.statusCode === 401
                ? "账号或密码不正确，请重新输入"
                : `连接服务失败（状态码 ${upstream.statusCode || "未知"}）`,
          });
        });
      },
    );
    req.on("error", (err) => {
      resolve({
        ok: false,
        status: 502,
        message: "暂时无法连接到相册服务，请稍后重试",
      });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, status: 504, message: "连接超时，请稍后重试" });
    });
    req.end();
  });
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

function isAllowedNcPath(pathname) {
  if (pathname.includes("..")) return false;
  return ALLOWED_NC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function proxyReadOnlyToNextcloud(req, res, ncPathAndQuery, authHeader, ncUrl) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "仅支持只读预览（管理操作请使用原 Nextcloud）" });
    return;
  }

  const parsedTarget = new URL(ncPathAndQuery, ncUrl);
  if (!isAllowedNcPath(parsedTarget.pathname)) {
    sendJson(res, 403, { error: `路径未在只读预览白名单内: ${parsedTarget.pathname}` });
    return;
  }

  const transport = parsedTarget.protocol === "https:" ? https : http;
  const forwardHeaders = {
    Authorization: authHeader,
    "OCS-APIRequest": "true",
    Host: parsedTarget.hostname === "127.0.0.1" ? "localhost" : parsedTarget.host,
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

      res.writeHead(upstreamRes.statusCode || 502, headers);
      upstreamRes.pipe(res);
    },
  );

  upstreamReq.on("error", (err) => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: `Nextcloud 代理请求失败: ${err.message}` });
    } else {
      res.end();
    }
  });

  req.on("close", () => {
    if (!upstreamReq.destroyed) upstreamReq.destroy();
  });

  upstreamReq.end();
}

/**
 * Shared Connect/Node middleware for /api/auth/* and /api/nc/*
 * Returns true if handled, false otherwise.
 */
export async function handleApiRequest(req, res) {
  const rawUrl = req.url || "/";
  const parsed = new URL(rawUrl, "http://localhost");
  const pathname = parsed.pathname;

  if (!pathname.startsWith("/api/")) return false;

  const config = getRuntimeConfig();

  if (pathname === "/api/health" && req.method === "GET") {
    sendJson(res, 200, { ok: true, mode: "read-only-preview" });
    return true;
  }

  if (pathname === "/api/auth/session" && req.method === "GET") {
    const auth = resolveAuth(req, config);
    if (!auth) {
      sendJson(res, 200, {
        authenticated: false,
        autoAuth: false,
        user: null,
        adminUrl: config.ncAdminUrl,
      });
      return true;
    }
    sendJson(res, 200, {
      authenticated: true,
      autoAuth: auth.autoAuth,
      user: auth.user,
      adminUrl: config.ncAdminUrl,
    });
    return true;
  }

  if (pathname === "/api/auth/login" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const username = String(body.username || "").trim();
      const password = String(body.password || "");
      if (!username || !password) {
        sendJson(res, 400, { error: "请输入账号和密码" });
        return true;
      }

      const verified = await verifyNextcloudCredentials(config.ncUrl, username, password);
      if (!verified.ok) {
        sendJson(res, verified.status || 401, { error: verified.message });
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
      );
      return true;
    } catch (err) {
      sendJson(res, 400, { error: err.message || "请求格式错误" });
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
    );
    return true;
  }

  if (pathname.startsWith("/api/nc/")) {
    const auth = resolveAuth(req, config);
    if (!auth) {
      sendJson(res, 401, { error: "请先登录" });
      return true;
    }
    const ncPathAndQuery = pathname.slice("/api/nc".length) + parsed.search;
    proxyReadOnlyToNextcloud(req, res, ncPathAndQuery, auth.authHeader, config.ncUrl);
    return true;
  }

  sendJson(res, 404, { error: "API route not found" });
  return true;
}
