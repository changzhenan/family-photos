import { canReadIndex, indexDenied } from "./index-access.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const HIDDEN_TAG_NAME = "已隐藏";
export const DEFAULT_CLUTTER_TAGS = [
  "待清理-截图杂图",
  "待清理-病历发票",
  "待清理-模糊废片",
  "重要证件",
];

const DEFAULT_DUP_DB_CANDIDATES = [
  path.join(projectRoot, "data", "duplicates_index.db"),
];

/* ---------------- Small XML & Path Utilities ---------------- */

function encodeDavPath(rawPath) {
  const clean = String(rawPath || "").replace(/^\/+/, "");
  if (!clean) return "";
  return (
    "/" +
    clean
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/")
  );
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function matchXmlTag(block, tagRegex) {
  const m = block.match(tagRegex);
  return m ? decodeXmlEntities(m[1].trim()) : "";
}

function parseDatetakenEpoch(dt) {
  const ms = Date.parse(String(dt || "").replace(" ", "T"));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

/* ---------------- In-Memory Caches ---------------- */

const insightsCache = new Map(); // userId -> { expiresAt, places, placeMap, trips }
const excludedCache = new Map(); // userId -> { expiresAt, hiddenIds, clutterIds, hiddenTagId }

export function invalidateFeatureCaches(userId) {
  if (userId) {
    excludedCache.delete(userId);
    insightsCache.delete(userId);
  } else {
    excludedCache.clear();
    insightsCache.clear();
  }
}

/* ---------------- Check-in / Visit Clustering ---------------- */

/**
 * Group a place's day buckets into distinct check-in visits.
 * Consecutive days or days within `gapDays` (default 2) count as the same visit.
 */
export function clusterDaysIntoVisits(dayBuckets, gapDays = 2) {
  if (!Array.isArray(dayBuckets) || dayBuckets.length === 0) return [];
  const sorted = [...dayBuckets]
    .filter((d) => Number.isFinite(Number(d?.dayid)) && Number(d?.count) > 0)
    .sort((a, b) => Number(a.dayid) - Number(b.dayid));
  if (sorted.length === 0) return [];

  const visits = [];
  let cur = {
    startDayId: Number(sorted[0].dayid),
    endDayId: Number(sorted[0].dayid),
    daysCount: 1,
    photoCount: Number(sorted[0].count),
    dayIds: [Number(sorted[0].dayid)],
  };

  for (let i = 1; i < sorted.length; i++) {
    const d = Number(sorted[i].dayid);
    const c = Number(sorted[i].count);
    if (d - cur.endDayId <= gapDays) {
      cur.endDayId = d;
      cur.daysCount += 1;
      cur.photoCount += c;
      cur.dayIds.push(d);
    } else {
      visits.push(cur);
      cur = {
        startDayId: d,
        endDayId: d,
        daysCount: 1,
        photoCount: c,
        dayIds: [d],
      };
    }
  }
  visits.push(cur);

  // Return newest visit first
  return visits.reverse().map((v, idx) => ({
    id: `${v.startDayId}-${v.endDayId}-${idx}`,
    startDayId: v.startDayId,
    endDayId: v.endDayId,
    daysCount: v.daysCount,
    photoCount: v.photoCount,
    dayIds: v.dayIds,
  }));
}

const insightsInFlight = new Map();
const excludedInFlight = new Map();

async function computePlaceInsights(auth, config, helpers) {
  const userId = auth.user.id;
  const cached = insightsCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }
  const existing = insightsInFlight.get(userId);
  if (existing) return existing;

  const task = (async () => {
    const placesRes = await helpers.ncRequest(
      config.ncUrl,
      auth.authHeader,
      "GET",
      "/apps/memories/api/clusters/places",
    );
    if (placesRes.status !== 200) {
      throw new Error(`读取地点列表失败 (${placesRes.status})`);
    }
    const rawPlaces = JSON.parse(placesRes.buf.toString("utf8"));
    const placesList = (Array.isArray(rawPlaces) ? rawPlaces : [])
      .slice()
      .sort((a, b) => Number(b.count || 0) - Number(a.count || 0))
      .slice(0, 80);

    const enriched = new Array(placesList.length);
    await helpers.runWithConcurrency(
      placesList.map((p, idx) => ({ p, idx })),
      8,
      async ({ p, idx }) => {
        try {
          const dRes = await helpers.ncRequest(
            config.ncUrl,
            auth.authHeader,
            "GET",
            `/apps/memories/api/days?places=${encodeURIComponent(String(p.osm_id))}`,
          );
          const days = dRes.status === 200 ? JSON.parse(dRes.buf.toString("utf8")) : [];
          const visits = clusterDaysIntoVisits(days, 2);
          enriched[idx] = {
            osm_id: p.osm_id,
            name: p.name,
            count: Number(p.count || 0),
            cover: p.cover ?? null,
            cover_etag: p.cover_etag ?? null,
            totalDays: Array.isArray(days) ? days.length : 0,
            visitCount: visits.length,
            lastVisitDayId: visits[0]?.endDayId ?? null,
            firstVisitDayId: visits[visits.length - 1]?.startDayId ?? null,
            visits,
          };
        } catch {
          enriched[idx] = {
            osm_id: p.osm_id,
            name: p.name,
            count: Number(p.count || 0),
            cover: p.cover ?? null,
            cover_etag: p.cover_etag ?? null,
            totalDays: 0,
            visitCount: 0,
            lastVisitDayId: null,
            firstVisitDayId: null,
            visits: [],
          };
        }
      },
    );

    // Build curated Trips: exclude resident/home places (frequent daily locations)
    const sortedByDays = [...enriched].sort((a, b) => b.totalDays - a.totalDays);
    const homeOsmIds = new Set(
      sortedByDays
        .filter((p, i) => p.totalDays >= 40 || p.visitCount >= 12 || (i === 0 && p.totalDays >= 20))
        .map((p) => p.osm_id),
    );

    const trips = [];
    for (const place of enriched) {
      if (homeOsmIds.has(place.osm_id)) continue;
      for (const v of place.visits) {
        if (v.photoCount < 8) continue;
        trips.push({
          id: `trip-${place.osm_id}-${v.startDayId}`,
          osm_id: place.osm_id,
          placeName: place.name,
          startDayId: v.startDayId,
          endDayId: v.endDayId,
          daysCount: v.daysCount,
          photoCount: v.photoCount,
          dayIds: v.dayIds,
          cover: place.cover,
          cover_etag: place.cover_etag,
        });
      }
    }
    trips.sort((a, b) => b.endDayId - a.endDayId || b.photoCount - a.photoCount);

    const placeMap = new Map(enriched.map((p) => [String(p.osm_id), p]));
    const entry = {
      expiresAt: Date.now() + 10 * 60 * 1000, // 10 minutes
      places: enriched,
      placeMap,
      trips: trips.slice(0, 36),
    };
    insightsCache.set(userId, entry);
    return entry;
  })();

  insightsInFlight.set(userId, task);
  try {
    return await task;
  } finally {
    insightsInFlight.delete(userId);
  }
}

/* ---------------- Duplicate SQLite Reader ---------------- */

let dupSqliteModule;
async function loadSqlite() {
  if (dupSqliteModule !== undefined) return dupSqliteModule;
  try {
    dupSqliteModule = await import("node:sqlite");
  } catch {
    dupSqliteModule = null;
  }
  return dupSqliteModule;
}

const dupDbHandles = new Map();

function resolveDupDbPath(config) {
  if (config.duplicatesDbPath) return config.duplicatesDbPath;
  for (const candidate of DEFAULT_DUP_DB_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return DEFAULT_DUP_DB_CANDIDATES[0];
}

async function openDupDb(config, writable = false) {
  const dbPath = resolveDupDbPath(config);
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
  const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  const handleKey = `${dbPath}:${writable ? "write" : "read"}`;
  let entry = dupDbHandles.get(handleKey);
  if (entry && entry.stamp !== stamp) {
    try {
      entry.db.close();
    } catch {
      // ignore close error
    }
    dupDbHandles.delete(handleKey);
    entry = null;
  }
  if (!entry) {
    try {
      const db = new sqlite.DatabaseSync(dbPath, { readOnly: !writable });
      db.exec("PRAGMA busy_timeout = 5000");
      entry = { db, stamp };
      dupDbHandles.set(handleKey, entry);
    } catch (err) {
      return { available: false, reason: "open_failed", error: err?.message || String(err) };
    }
  }
  if (!canReadIndex(entry.db, config)) return indexDenied;
  return { available: true, db: entry.db, dbPath };
}

export async function removeDeletedFromDuplicateIndex(config, fileids) {
  if (fileids.length === 0) return null;
  const opened = await openDupDb(config, true);
  if (!opened.available) {
    return opened.reason === "index_not_found" ? null : "查重索引无法写入，请检查权限后重试";
  }
  const { db } = opened;
  try {
    db.exec("BEGIN IMMEDIATE");
    const affectedGroups = new Set();
    const findGroups = db.prepare("SELECT group_id FROM dup_group_members WHERE fileid = ?");
    const deleteMember = db.prepare("DELETE FROM dup_group_members WHERE fileid = ?");
    const deleteHash = db.prepare("DELETE FROM photo_hash WHERE fileid = ?");
    for (const fileid of fileids) {
      for (const row of findGroups.all(fileid)) affectedGroups.add(row.group_id);
      deleteMember.run(fileid);
      deleteHash.run(fileid);
    }
    const members = db.prepare(
      `SELECT m.fileid, h.size FROM dup_group_members m
       JOIN photo_hash h ON h.fileid = m.fileid WHERE m.group_id = ?
       ORDER BY m.is_best DESC, (h.width * h.height) DESC, h.size DESC, m.fileid`,
    );
    for (const groupId of affectedGroups) {
      const remaining = members.all(groupId);
      if (remaining.length < 2) {
        db.prepare("DELETE FROM dup_group_members WHERE group_id = ?").run(groupId);
        db.prepare("DELETE FROM dup_groups WHERE group_id = ?").run(groupId);
        continue;
      }
      const bestFileId = remaining[0].fileid;
      const reclaimableBytes = remaining.slice(1).reduce((total, item) => total + Number(item.size), 0);
      db.prepare("UPDATE dup_group_members SET is_best = (fileid = ?) WHERE group_id = ?")
        .run(bestFileId, groupId);
      db.prepare(
        "UPDATE dup_groups SET item_count = ?, reclaimable_bytes = ?, best_fileid = ? WHERE group_id = ?",
      ).run(remaining.length, reclaimableBytes, bestFileId, groupId);
    }
    db.exec("COMMIT");
    return null;
  } catch {
    if (db.isTransaction) db.exec("ROLLBACK");
    return "照片已处理，但查重索引同步失败，请稍后重试";
  }
}

/* ---------------- Tag -> FileIDs Resolver ---------------- */

async function fetchFileIdsForTag(auth, config, helpers, tagName) {
  const daysRes = await helpers.ncRequest(
    config.ncUrl,
    auth.authHeader,
    "GET",
    `/apps/memories/api/days?tags=${encodeURIComponent(tagName)}`,
  );
  if (daysRes.status !== 200) return [];
  const buckets = JSON.parse(daysRes.buf.toString("utf8"));
  if (!Array.isArray(buckets) || buckets.length === 0) return [];

  const ids = new Set();
  const pendingDayIds = [];
  for (const b of buckets) {
    if (Array.isArray(b.detail) && b.detail.length > 0) {
      for (const p of b.detail) {
        if (p?.fileid) ids.add(Number(p.fileid));
      }
    } else if (b?.dayid !== undefined) {
      pendingDayIds.push(Number(b.dayid));
    }
  }

  // Batch fetch remaining dayIds in chunks of 40
  const chunks = [];
  for (let i = 0; i < pendingDayIds.length; i += 40) {
    chunks.push(pendingDayIds.slice(i, i + 40));
  }
  await helpers.runWithConcurrency(chunks, 4, async (chunk) => {
    try {
      const r = await helpers.ncRequest(
        config.ncUrl,
        auth.authHeader,
        "GET",
        `/apps/memories/api/days/${chunk.join(",")}?tags=${encodeURIComponent(tagName)}`,
      );
      if (r.status !== 200) return;
      const items = JSON.parse(r.buf.toString("utf8"));
      if (Array.isArray(items)) {
        for (const p of items) {
          if (p?.fileid) ids.add(Number(p.fileid));
        }
      }
    } catch {
      // ignore chunk error
    }
  });
  return Array.from(ids);
}

async function resolveExcludedIds(auth, config, helpers) {
  const userId = auth.user.id;
  const cached = excludedCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }
  const existing = excludedInFlight.get(userId);
  if (existing) return existing;

  const task = (async () => {
    const tagsRes = await helpers.ncRequest(
      config.ncUrl,
      auth.authHeader,
      "GET",
      "/apps/memories/api/clusters/tags",
    );
    const existingTags =
      tagsRes.status === 200 ? JSON.parse(tagsRes.buf.toString("utf8")) : [];
    const existingSet = new Set(
      (Array.isArray(existingTags) ? existingTags : []).map((t) => String(t.name)),
    );

    const hiddenIds = existingSet.has(HIDDEN_TAG_NAME)
      ? await fetchFileIdsForTag(auth, config, helpers, HIDDEN_TAG_NAME)
      : [];

    const clutterTagsPresent = DEFAULT_CLUTTER_TAGS.filter((t) => existingSet.has(t));
    const clutterSet = new Set();
    await helpers.runWithConcurrency(clutterTagsPresent, 4, async (tagName) => {
      const list = await fetchFileIdsForTag(auth, config, helpers, tagName);
      for (const id of list) clutterSet.add(id);
    });

    const entry = {
      expiresAt: Date.now() + 90 * 1000,
      hiddenIds,
      clutterIds: Array.from(clutterSet),
      clutterTags: clutterTagsPresent,
    };
    excludedCache.set(userId, entry);
    return entry;
  })();

  excludedInFlight.set(userId, task);
  try {
    return await task;
  } finally {
    excludedInFlight.delete(userId);
  }
}

/* ---------------- Ensure System Tag ---------------- */

async function ensureSystemTag(auth, config, helpers, tagName) {
  const all = await helpers.listAllSystemTags(config.ncUrl, auth.authHeader);
  const found = all.find((t) => t.name === tagName);
  if (found) return found.id;

  const createRes = await helpers.ncRequest(
    config.ncUrl,
    auth.authHeader,
    "POST",
    "/remote.php/dav/systemtags",
    { body: { name: tagName, userVisible: true, userAssignable: true } },
  );
  if (createRes.status === 201 || createRes.status === 200) {
    const loc = String(createRes.headers["content-location"] || createRes.headers.location || "");
    const m = loc.match(/\/(\d+)\/?$/);
    if (m) return Number(m[1]);
  }
  const refreshed = await helpers.listAllSystemTags(config.ncUrl, auth.authHeader);
  const created = refreshed.find((t) => t.name === tagName);
  if (!created) throw new Error(`无法创建系统标签「${tagName}」`);
  return created.id;
}

/* ---------------- Favorite Helper ---------------- */

async function setPhotoFavorite(auth, config, helpers, fileid, favorite) {
  const infoRes = await helpers.ncRequest(
    config.ncUrl,
    auth.authHeader,
    "GET",
    `/apps/memories/api/image/info/${fileid}`,
  );
  if (infoRes.status !== 200) {
    throw new Error(`无法读取照片信息 (${infoRes.status})`);
  }
  const info = JSON.parse(infoRes.buf.toString("utf8"));
  const filename = String(info?.filename || "");
  if (!filename) {
    throw new Error("照片缺少文件路径");
  }

  const davPath = `/remote.php/dav/files/${encodeURIComponent(auth.user.id)}${encodeDavPath(filename)}`;
  const xml =
    '<?xml version="1.0"?>' +
    '<d:propertyupdate xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">' +
    `<d:set><d:prop><oc:favorite>${favorite ? "1" : "0"}</oc:favorite></d:prop></d:set>` +
    "</d:propertyupdate>";

  const patchRes = await helpers.ncRequest(config.ncUrl, auth.authHeader, "PROPPATCH", davPath, {
    body: xml,
    headers: { "Content-Type": "application/xml; charset=utf-8" },
  });
  if (patchRes.status !== 200 && patchRes.status !== 204 && patchRes.status !== 207) {
    throw new Error(helpers.extractUpstreamError(patchRes, `更新收藏状态失败 (${patchRes.status})`));
  }
  return { ok: true, fileid, favorite: Boolean(favorite) };
}

/* ---------------- Main Feature Router ---------------- */

export async function handleFeatureRequest(req, res, pathname, parsed, auth, config, helpers) {
  const { sendJson, readJsonBody, ncRequest, runWithConcurrency, extractUpstreamError } = helpers;

  // 1. POST /api/manage/photos/:fileid/favorite — toggle single photo favorite
  const favMatch = pathname.match(/^\/api\/manage\/photos\/(\d+)\/favorite$/);
  if (favMatch && req.method === "POST") {
    const fileid = Number(favMatch[1]);
    try {
      const body = await readJsonBody(req);
      const favorite = Boolean(body.favorite);
      const result = await setPhotoFavorite(auth, config, helpers, fileid, favorite);
      sendJson(res, 200, result, {}, req);
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "更新收藏失败" }, {}, req);
    }
    return true;
  }

  // 2. POST /api/manage/photos/favorite/batch — batch favorite/unfavorite
  if (pathname === "/api/manage/photos/favorite/batch" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const rawIds = Array.isArray(body.fileids) ? body.fileids : [];
      const fileids = Array.from(
        new Set(rawIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
      ).slice(0, 300);
      const favorite = Boolean(body.favorite);
      if (fileids.length === 0) {
        sendJson(res, 400, { error: "请选择至少一张照片" }, {}, req);
        return true;
      }
      const succeeded = [];
      const failed = [];
      await runWithConcurrency(fileids, 5, async (fileid) => {
        try {
          await setPhotoFavorite(auth, config, helpers, fileid, favorite);
          succeeded.push(fileid);
        } catch (e) {
          failed.push({ fileid, error: e?.message || "失败" });
        }
      });
      sendJson(res, 200, { ok: failed.length === 0, favorite, succeeded, failed }, {}, req);
    } catch (err) {
      sendJson(res, 400, { error: err?.message || "批量收藏失败" }, {}, req);
    }
    return true;
  }

  // 3. POST /api/manage/photos/hidden — hide or unhide photos via system tag「已隐藏」
  if (pathname === "/api/manage/photos/hidden" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const rawIds = Array.isArray(body.fileids) ? body.fileids : [];
      const fileids = Array.from(
        new Set(rawIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
      ).slice(0, 300);
      const hidden = Boolean(body.hidden);
      if (fileids.length === 0) {
        sendJson(res, 400, { error: "请选择至少一张照片" }, {}, req);
        return true;
      }

      const tagId = await ensureSystemTag(auth, config, helpers, HIDDEN_TAG_NAME);
      const payload = hidden ? { add: [tagId], remove: [] } : { add: [], remove: [tagId] };
      const succeeded = [];
      const failed = [];
      await runWithConcurrency(fileids, 6, async (fileid) => {
        try {
          const r = await ncRequest(
            config.ncUrl,
            auth.authHeader,
            "PATCH",
            `/apps/memories/api/tags/set/${fileid}`,
            { body: payload },
          );
          if (r.status >= 200 && r.status < 300) {
            succeeded.push(fileid);
          } else {
            failed.push({ fileid, error: extractUpstreamError(r, `HTTP ${r.status}`) });
          }
        } catch (e) {
          failed.push({ fileid, error: e?.message || "网络错误" });
        }
      });
      excludedCache.delete(auth.user.id);
      sendJson(res, 200, { ok: failed.length === 0, hidden, tagId, succeeded, failed }, {}, req);
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "更新隐藏状态失败" }, {}, req);
    }
    return true;
  }

  // 4. GET /api/manage/excluded-ids — fileids for hidden album & clutter tags
  if (pathname === "/api/manage/excluded-ids" && req.method === "GET") {
    try {
      const data = await resolveExcludedIds(auth, config, helpers);
      sendJson(
        res,
        200,
        {
          hiddenTagName: HIDDEN_TAG_NAME,
          hiddenIds: data.hiddenIds,
          clutterIds: data.clutterIds,
          clutterTags: data.clutterTags,
        },
        {},
        req,
      );
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "读取过滤列表失败" }, {}, req);
    }
    return true;
  }

  // 5. POST /api/manage/share — create 30-day read-only Nextcloud public share link
  if (pathname === "/api/manage/share" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const fileid = Number(body.fileid);
      const expireDays = Math.max(1, Math.min(90, Number(body.expireDays || 30) || 30));
      if (!Number.isInteger(fileid) || fileid <= 0) {
        sendJson(res, 400, { error: "无效的照片 ID" }, {}, req);
        return true;
      }
      const infoRes = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "GET",
        `/apps/memories/api/image/info/${fileid}`,
      );
      if (infoRes.status !== 200) {
        sendJson(res, 502, { error: `无法读取照片路径 (${infoRes.status})` }, {}, req);
        return true;
      }
      const info = JSON.parse(infoRes.buf.toString("utf8"));
      const filename = String(info?.filename || "");
      if (!filename) {
        sendJson(res, 400, { error: "照片缺少路径信息" }, {}, req);
        return true;
      }

      const expire = new Date(Date.now() + expireDays * 86400 * 1000);
      const expireDate = expire.toISOString().slice(0, 10);
      const form = new URLSearchParams({
        path: filename,
        shareType: "3", // public link
        permissions: "1", // read-only
        expireDate,
      });

      const shareRes = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "POST",
        "/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json",
        {
          body: form.toString(),
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "OCS-APIRequest": "true",
            Accept: "application/json",
          },
        },
      );
      if (shareRes.status >= 200 && shareRes.status < 300) {
        const parsedShare = JSON.parse(shareRes.buf.toString("utf8"));
        const d = parsedShare?.ocs?.data;
        if (d?.url) {
          sendJson(
            res,
            200,
            {
              ok: true,
              url: String(d.url),
              token: String(d.token || ""),
              expireDate,
              filename,
            },
            {},
            req,
          );
          return true;
        }
      }
      sendJson(
        res,
        shareRes.status || 502,
        { error: extractUpstreamError(shareRes, "创建分享链接失败，请确认 Nextcloud 已开启外链分享") },
        {},
        req,
      );
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "创建分享链接失败" }, {}, req);
    }
    return true;
  }

  // 6. GET /api/manage/trash — list deleted photos/videos in Nextcloud Trashbin
  if (pathname === "/api/manage/trash" && req.method === "GET") {
    try {
      const userEnc = encodeURIComponent(auth.user.id);
      const xml =
        '<?xml version="1.0"?>' +
        '<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">' +
        "<d:prop><d:getcontentlength/><d:getcontenttype/><oc:fileid/><nc:trashbin-filename/><nc:trashbin-original-location/><nc:trashbin-deletion-time/></d:prop>" +
        "</d:propfind>";

      const propRes = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "PROPFIND",
        `/remote.php/dav/trashbin/${userEnc}/trash`,
        {
          body: xml,
          headers: { Depth: "1", "Content-Type": "application/xml; charset=utf-8" },
        },
      );
      if (propRes.status !== 207 && propRes.status !== 200) {
        sendJson(
          res,
          propRes.status || 502,
          { error: extractUpstreamError(propRes, `读取回收站失败 (${propRes.status})`) },
          {},
          req,
        );
        return true;
      }

      const text = propRes.buf.toString("utf8");
      const responses = text.match(/<d:response>[\s\S]*?<\/d:response>/gi) || [];
      const items = [];
      for (const block of responses) {
        const href = matchXmlTag(block, /<d:href>([^<]*)<\/d:href>/i);
        if (!href || href.endsWith("/trash/")) continue;
        const mimetype = matchXmlTag(block, /<d:getcontenttype>([^<]*)<\/d:getcontenttype>/i);
        const filename = matchXmlTag(block, /<nc:trashbin-filename>([^<]*)<\/nc:trashbin-filename>/i);
        const isMedia =
          mimetype.startsWith("image/") ||
          mimetype.startsWith("video/") ||
          /\.(jpe?g|png|heic|heif|webp|gif|mp4|mov|m4v|mkv)$/i.test(filename);
        if (!isMedia) continue;

        const fileid = Number(matchXmlTag(block, /<oc:fileid>([^<]*)<\/oc:fileid>/i) || 0);
        const size = Number(matchXmlTag(block, /<d:getcontentlength>([^<]*)<\/d:getcontentlength>/i) || 0);
        const originalLocation = matchXmlTag(
          block,
          /<nc:trashbin-original-location>([^<]*)<\/nc:trashbin-original-location>/i,
        );
        const deletionTime = Number(
          matchXmlTag(block, /<nc:trashbin-deletion-time>([^<]*)<\/nc:trashbin-deletion-time>/i) || 0,
        );
        items.push({
          href,
          fileid,
          filename: filename || decodeURIComponent(path.posix.basename(href)),
          originalLocation,
          deletionTime,
          size,
          mimetype: mimetype || "image/*",
          isVideo: mimetype.startsWith("video/") || /\.(mp4|mov|m4v|mkv)$/i.test(filename),
        });
      }
      items.sort((a, b) => b.deletionTime - a.deletionTime);
      sendJson(res, 200, { items, total: items.length }, {}, req);
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "读取回收站失败" }, {}, req);
    }
    return true;
  }

  // 7. POST /api/manage/trash/restore — restore one or more items from Nextcloud Trashbin
  if (pathname === "/api/manage/trash/restore" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const hrefs = Array.isArray(body.hrefs)
        ? body.hrefs.map(String)
        : body.href
          ? [String(body.href)]
          : [];
      const userEnc = encodeURIComponent(auth.user.id);
      const trashPrefix = `/remote.php/dav/trashbin/${userEnc}/trash/`;

      const validHrefs = hrefs.filter((h) => h.startsWith(trashPrefix) && !h.includes(".."));
      if (validHrefs.length === 0) {
        sendJson(res, 400, { error: "无效的回收站项目路径" }, {}, req);
        return true;
      }

      const succeeded = [];
      const failed = [];
      await runWithConcurrency(validHrefs, 4, async (href) => {
        try {
          const trashName = href.slice(trashPrefix.length);
          const destUrl = `${config.ncUrl}/remote.php/dav/trashbin/${userEnc}/restore/${trashName}`;
          const moveRes = await ncRequest(config.ncUrl, auth.authHeader, "MOVE", href, {
            headers: { Destination: destUrl },
          });
          if (moveRes.status >= 200 && moveRes.status < 300) {
            succeeded.push(href);
          } else {
            failed.push({ href, error: extractUpstreamError(moveRes, `HTTP ${moveRes.status}`) });
          }
        } catch (e) {
          failed.push({ href, error: e?.message || "恢复失败" });
        }
      });
      invalidateFeatureCaches(auth.user.id);
      sendJson(res, 200, { ok: failed.length === 0, succeeded, failed }, {}, req);
    } catch (err) {
      sendJson(res, 400, { error: err?.message || "恢复回收站项目失败" }, {}, req);
    }
    return true;
  }

  // 8. GET /api/manage/trash/preview?href=... — safely stream trash media preview without buffering into memory
  if (pathname === "/api/manage/trash/preview" && req.method === "GET") {
    const href = String(parsed.searchParams.get("href") || "");
    const userEnc = encodeURIComponent(auth.user.id);
    const trashPrefix = `/remote.php/dav/trashbin/${userEnc}/trash/`;
    if (!href.startsWith(trashPrefix) || href.includes("..")) {
      sendJson(res, 400, { error: "无效的预览路径" }, {}, req);
      return true;
    }
    try {
      const targetUrl = new URL(href, config.ncUrl);
      if (targetUrl.origin !== new URL(config.ncUrl).origin) {
        sendJson(res, 403, { error: "非法预览路径" }, {}, req);
        return true;
      }
      if (typeof helpers.streamDirectToNextcloud === "function") {
        helpers.streamDirectToNextcloud(req, res, targetUrl, auth.authHeader, null);
        return true;
      }
      const imgRes = await ncRequest(config.ncUrl, auth.authHeader, "GET", href);
      if (imgRes.status !== 200) {
        res.writeHead(imgRes.status || 404);
        res.end();
        return true;
      }
      res.writeHead(200, {
        "Content-Type": imgRes.headers["content-type"] || "application/octet-stream",
        "Cache-Control": "private, max-age=300",
        "Content-Length": imgRes.buf.length,
      });
      res.end(imgRes.buf);
    } catch {
      res.writeHead(502);
      res.end();
    }
    return true;
  }

  // 9. GET /api/recent-added?limit=150 — recently added/modified photos via WebDAV SEARCH
  if (pathname === "/api/recent-added" && req.method === "GET") {
    try {
      const limitRaw = Number(parsed.searchParams.get("limit") || 150);
      const limit = Math.max(10, Math.min(300, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 150));
      const userEnc = encodeURIComponent(auth.user.id);
      const xml =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<d:searchrequest xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">' +
        "<d:basicsearch>" +
        "<d:select><d:prop><oc:fileid/><d:getetag/><d:getcontenttype/><d:getcontentlength/><d:getlastmodified/><oc:favorite/></d:prop></d:select>" +
        `<d:from><d:scope><d:href>/files/${userEnc}/Photos</d:href><d:depth>infinity</d:depth></d:scope></d:from>` +
        "<d:where><d:or><d:like><d:prop><d:getcontenttype/></d:prop><d:literal>image/%</d:literal></d:like><d:like><d:prop><d:getcontenttype/></d:prop><d:literal>video/%</d:literal></d:like></d:or></d:where>" +
        "<d:orderby><d:order><d:prop><d:getlastmodified/></d:prop><d:descending/></d:order></d:orderby>" +
        `<d:limit><d:nresults>${limit}</d:nresults></d:limit>` +
        "</d:basicsearch>" +
        "</d:searchrequest>";

      const searchRes = await ncRequest(config.ncUrl, auth.authHeader, "SEARCH", "/remote.php/dav", {
        body: xml,
        headers: { "Content-Type": "text/xml; charset=utf-8" },
      });
      if (searchRes.status !== 207 && searchRes.status !== 200) {
        sendJson(
          res,
          searchRes.status || 502,
          { error: extractUpstreamError(searchRes, "读取最近添加照片失败") },
          {},
          req,
        );
        return true;
      }

      const text = searchRes.buf.toString("utf8");
      const responses = text.match(/<d:response>[\s\S]*?<\/d:response>/gi) || [];
      const items = [];
      for (const block of responses) {
        const href = matchXmlTag(block, /<d:href>([^<]*)<\/d:href>/i);
        const fileid = Number(matchXmlTag(block, /<oc:fileid>([^<]*)<\/oc:fileid>/i) || 0);
        if (!fileid) continue;
        const mimetype = matchXmlTag(block, /<d:getcontenttype>([^<]*)<\/d:getcontenttype>/i) || "image/*";
        const etag = matchXmlTag(block, /<d:getetag>([^<]*)<\/d:getetag>/i).replace(/^"|"$/g, "");
        const size = Number(matchXmlTag(block, /<d:getcontentlength>([^<]*)<\/d:getcontentlength>/i) || 0);
        const lastModStr = matchXmlTag(block, /<d:getlastmodified>([^<]*)<\/d:getlastmodified>/i);
        const mtimeMs = Date.parse(lastModStr);
        const epoch = Number.isFinite(mtimeMs) ? Math.floor(mtimeMs / 1000) : 0;
        const dayid = epoch > 0 ? Math.floor(epoch / 86400) : 0;
        const fav = matchXmlTag(block, /<oc:favorite>([^<]*)<\/oc:favorite>/i) === "1" ? 1 : 0;
        const basename = decodeURIComponent(path.posix.basename(href || "")) || `IMG_${fileid}`;
        const isvideo = mimetype.startsWith("video/") ? 1 : 0;

        items.push({
          fileid,
          dayid,
          w: 1000,
          h: 1000,
          etag,
          basename,
          size,
          epoch,
          mimetype,
          indexed_at: epoch,
          isvideo,
          isfavorite: fav,
        });
      }
      sendJson(res, 200, { items, total: items.length }, {}, req);
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "读取最近添加照片失败" }, {}, req);
    }
    return true;
  }

  // 10. GET /api/insights/places — place check-in counts & visit timelines
  if (pathname === "/api/insights/places" && req.method === "GET") {
    try {
      const data = await computePlaceInsights(auth, config, helpers);
      sendJson(res, 200, { places: data.places }, {}, req);
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "统计地点打卡次数失败" }, {}, req);
    }
    return true;
  }

  // 11. GET /api/insights/place/:osmId — single place visit timeline (fast path)
  const placeInsightMatch = pathname.match(/^\/api\/insights\/place\/(-?\d+)$/);
  if (placeInsightMatch && req.method === "GET") {
    const osmId = placeInsightMatch[1];
    try {
      const cached = insightsCache.get(auth.user.id);
      if (cached && cached.expiresAt > Date.now() && cached.placeMap.has(osmId)) {
        sendJson(res, 200, cached.placeMap.get(osmId), {}, req);
        return true;
      }
      const dRes = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "GET",
        `/apps/memories/api/days?places=${encodeURIComponent(osmId)}`,
      );
      if (dRes.status !== 200) {
        sendJson(res, dRes.status || 502, { error: "读取地点打卡记录失败" }, {}, req);
        return true;
      }
      const days = JSON.parse(dRes.buf.toString("utf8"));
      const visits = clusterDaysIntoVisits(days, 2);
      const count = Array.isArray(days) ? days.reduce((s, d) => s + Number(d.count || 0), 0) : 0;
      sendJson(
        res,
        200,
        {
          osm_id: Number(osmId),
          count,
          totalDays: Array.isArray(days) ? days.length : 0,
          visitCount: visits.length,
          lastVisitDayId: visits[0]?.endDayId ?? null,
          firstVisitDayId: visits[visits.length - 1]?.startDayId ?? null,
          visits,
        },
        {},
        req,
      );
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "读取地点打卡记录失败" }, {}, req);
    }
    return true;
  }

  // 12. GET /api/insights/trips — auto-clustered trips from non-home places
  if (pathname === "/api/insights/trips" && req.method === "GET") {
    try {
      const data = await computePlaceInsights(auth, config, helpers);
      sendJson(res, 200, { trips: data.trips }, {}, req);
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "生成旅程失败" }, {}, req);
    }
    return true;
  }

  // 13. GET /api/duplicates/status & /api/duplicates/groups — local offline duplicate SQLite index
  if (pathname === "/api/duplicates/status" && req.method === "GET") {
    try {
      const opened = await openDupDb(config);
      if (!opened.available) {
        sendJson(
          res,
          200,
          {
            available: false,
            reason: opened.reason,
            scanned: 0,
            exactGroups: 0,
            similarGroups: 0,
            totalGroups: 0,
            reclaimableBytes: 0,
            lastUpdated: null,
          },
          {},
          req,
        );
        return true;
      }
      const db = opened.db;
      const scannedRow = db.prepare("SELECT COUNT(*) AS n, MAX(updated_at) AS lastUpdated FROM photo_hash").get();
      const groupRows = db
        .prepare(
          "SELECT kind, COUNT(*) AS cnt, COALESCE(SUM(reclaimable_bytes), 0) AS bytes FROM dup_groups GROUP BY kind",
        )
        .all();
      let exactGroups = 0;
      let similarGroups = 0;
      let reclaimableBytes = 0;
      for (const r of groupRows) {
        if (r.kind === "exact") exactGroups = Number(r.cnt || 0);
        else similarGroups += Number(r.cnt || 0);
        reclaimableBytes += Number(r.bytes || 0);
      }
      sendJson(
        res,
        200,
        {
          available: true,
          scanned: Number(scannedRow?.n || 0),
          exactGroups,
          similarGroups,
          totalGroups: exactGroups + similarGroups,
          reclaimableBytes,
          lastUpdated: scannedRow?.lastUpdated || null,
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
          error: err?.message || "读取查重索引失败",
          scanned: 0,
          exactGroups: 0,
          similarGroups: 0,
          totalGroups: 0,
          reclaimableBytes: 0,
          lastUpdated: null,
        },
        {},
        req,
      );
    }
    return true;
  }

  if (pathname === "/api/duplicates/groups" && req.method === "GET") {
    try {
      const opened = await openDupDb(config);
      if (!opened.available) {
        sendJson(res, 200, { available: false, reason: opened.reason, groups: [] }, {}, req);
        return true;
      }
      const kind = String(parsed.searchParams.get("kind") || "all");
      const limitRaw = Number(parsed.searchParams.get("limit") || 60);
      const limit = Math.max(1, Math.min(200, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 60));

      const db = opened.db;
      const whereClause = kind === "exact" || kind === "similar" ? "WHERE kind = ?" : "";
      const params = kind === "exact" || kind === "similar" ? [kind, limit] : [limit];

      const groupsRaw = db
        .prepare(
          `SELECT group_id, kind, item_count, reclaimable_bytes, best_fileid, avg_distance
           FROM dup_groups ${whereClause}
           ORDER BY reclaimable_bytes DESC, item_count DESC
           LIMIT ?`,
        )
        .all(...params);

      const memberStmt = db.prepare(
        `SELECT m.fileid, m.is_best, h.rel_path, h.datetaken, h.width, h.height, h.size, h.etag
         FROM dup_group_members m
         JOIN photo_hash h ON h.fileid = m.fileid
         WHERE m.group_id = ?
         ORDER BY m.is_best DESC, (h.width * h.height) DESC, h.size DESC`,
      );

      let hiddenSet = new Set();
      try {
        const excl = await resolveExcludedIds(auth, config, helpers);
        hiddenSet = new Set(excl.hiddenIds);
      } catch {
        // fallback if excluded lookup fails
      }

      const groups = groupsRaw
        .map((g) => {
          const members = memberStmt
            .all(g.group_id)
            .map((m) => ({
              fileid: Number(m.fileid),
              basename: path.posix.basename(String(m.rel_path || "")),
              relPath: String(m.rel_path || ""),
              datetaken: String(m.datetaken || ""),
              epoch: parseDatetakenEpoch(m.datetaken),
              w: Number(m.width || 0),
              h: Number(m.height || 0),
              size: Number(m.size || 0),
              etag: m.etag ? String(m.etag) : "",
              isBest: Number(m.is_best) === 1,
            }))
            .filter((m) => !hiddenSet.has(m.fileid));
          return {
            groupId: String(g.group_id),
            kind: String(g.kind),
            itemCount: members.length,
            reclaimableBytes: Number(g.reclaimable_bytes || 0),
            bestFileId: Number(g.best_fileid || members[0]?.fileid || 0),
            avgDistance: Number(g.avg_distance || 0),
            items: members,
          };
        })
        .filter((g) => g.items.length >= 2);

      sendJson(res, 200, { available: true, groups }, {}, req);
    } catch (err) {
      sendJson(res, 500, { error: err?.message || "读取重复照片分组失败" }, {}, req);
    }
    return true;
  }

  return false;
}
