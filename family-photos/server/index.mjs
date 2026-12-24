import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { getRuntimeConfig, handleApiRequest } from "./proxy.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(projectRoot, "dist");
const certFile = path.join(projectRoot, "certs", "dev-cert.pem");
const keyFile = path.join(projectRoot, "certs", "dev-key.pem");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff2": "font/woff2",
};

const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".css", ".svg", ".json", ".webmanifest"]);
const compressedCache = new Map();

function getCompressed(filePath, mtimeMs, encoding) {
  const key = `${filePath}:${mtimeMs}:${encoding}`;
  const hit = compressedCache.get(key);
  if (hit) return hit;

  const raw = fs.readFileSync(filePath);
  const buf =
    encoding === "br"
      ? zlib.brotliCompressSync(raw, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
        })
      : zlib.gzipSync(raw, { level: 6 });

  if (compressedCache.size > 200) compressedCache.clear();
  compressedCache.set(key, buf);
  return buf;
}

function pickEncoding(req, ext, size) {
  if (size < 1024 || !COMPRESSIBLE_EXTS.has(ext)) return null;
  const ae = String(req.headers["accept-encoding"] || "");
  if (ae.includes("br")) return "br";
  if (ae.includes("gzip")) return "gzip";
  return null;
}

function serveStatic(req, res) {
  const method = req.method || "GET";
  const urlPath = (req.url || "/").split("?")[0];
  let safePath;
  try {
    safePath = decodeURIComponent(urlPath);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }
  if (safePath === "/") safePath = "/index.html";
  const candidate = path.resolve(distDir, "." + safePath);

  const fileToServe =
    (candidate === distDir || candidate.startsWith(distDir + path.sep)) &&
    fs.existsSync(candidate) &&
    fs.statSync(candidate).isFile()
      ? candidate
      : path.join(distDir, "index.html");

  if (!fs.existsSync(fileToServe)) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("dist/ not found. Please run `npm run build` first.");
    return;
  }

  const stat = fs.statSync(fileToServe);
  const ext = path.extname(fileToServe).toLowerCase();
  const isAsset = fileToServe.includes(`${path.sep}assets${path.sep}`);
  const isSw = safePath === "/sw.js";
  const cacheControl = isSw
    ? "no-cache, no-store, must-revalidate"
    : isAsset
      ? "public, max-age=31536000, immutable"
      : "no-cache";

  const encoding = pickEncoding(req, ext, stat.size);
  if (encoding) {
    const buf = getCompressed(fileToServe, stat.mtimeMs, encoding);
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Encoding": encoding,
      "Content-Length": buf.length,
      Vary: "Accept-Encoding",
      "Cache-Control": cacheControl,
      "Last-Modified": stat.mtime.toUTCString(),
    });
    res.end(method === "HEAD" ? undefined : buf);
    return;
  }

  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": cacheControl,
    "Last-Modified": stat.mtime.toUTCString(),
  };
  if (ext === ".mp3") {
    headers["Accept-Ranges"] = "bytes";
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (method === "GET" && range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      if (start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        ...headers,
        "Content-Length": end - start + 1,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      });
      fs.createReadStream(fileToServe, { start, end }).pipe(res);
      return;
    }
  }
  res.writeHead(200, headers);
  if (method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(fileToServe).pipe(res);
}

const config = getRuntimeConfig();

const requestHandler = async (req, res) => {
  try {
    const handled = await handleApiRequest(req, res);
    if (handled) return;
    serveStatic(req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: err?.message || "Internal server error" }));
    }
  }
};

const useHttps =
  process.env.HTTPS !== "0" && fs.existsSync(certFile) && fs.existsSync(keyFile);

const server = useHttps
  ? https.createServer(
      { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) },
      requestHandler,
    )
  : http.createServer(requestHandler);

const protocol = useHttps ? "https" : "http";

server.listen(config.port, config.host, () => {
  console.log(`[家庭相册] 服务已启动 (Brotli/Gzip): ${protocol}://${config.host}:${config.port}`);
  console.log(`[家庭相册] Nextcloud 代理目标: ${config.ncUrl}`);
});
