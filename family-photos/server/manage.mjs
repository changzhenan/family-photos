import { invalidateFeatureCaches, removeDeletedFromDuplicateIndex } from "./features.mjs";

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

export async function listAllSystemTags(ncUrl, authHeader, ncRequest) {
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

export async function runWithConcurrency(items, limit, worker) {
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

export function extractUpstreamError(res, fallback) {
  try {
    const j = JSON.parse(res.buf.toString("utf8"));
    return j.message || j.error || fallback;
  } catch {
    return fallback;
  }
}

async function isConfirmedMissingPhoto(response, fileid, auth, config, ncRequest) {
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

export async function handleManageRequest(req, res, pathname, auth, config, helpers) {
  const { ncRequest, readJsonBody, sendJson, thumbCache, clusterCoverCache } = helpers;
  // 1. GET /api/manage/tags/all — list all system tags (including newly created 0-photo tags)
  if (pathname === "/api/manage/tags/all" && req.method === "GET") {
    try {
      const tags = await listAllSystemTags(config.ncUrl, auth.authHeader, ncRequest);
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
          const all = await listAllSystemTags(config.ncUrl, auth.authHeader, ncRequest);
          const found = all.find((t) => t.name === name);
          id = found?.id || 0;
        }
        sendJson(res, 201, { id, name, existed: false }, {}, req);
        return true;
      }

      if (createRes.status === 409) {
        const all = await listAllSystemTags(config.ncUrl, auth.authHeader, ncRequest);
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
          if (await isConfirmedMissingPhoto(retained, retainedFileId, auth, config, ncRequest)) {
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
          } else if (body.retainedFileId !== undefined && await isConfirmedMissingPhoto(r, fileid, auth, config, ncRequest)) {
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
