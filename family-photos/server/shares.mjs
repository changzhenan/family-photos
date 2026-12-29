import path from "node:path";
import { invalidateFeatureCaches } from "./features.mjs";

/**
 * Extended management endpoints:
 * - GET    /api/manage/shares          (list public share links)
 * - DELETE /api/manage/shares/:id      (revoke a public share link)
 * - POST   /api/manage/trash/delete    (permanently delete trash items)
 * - PUT    /api/manage/people/:id      (rename a Recognize face cluster)
 */
export async function handleExtendedManageRequest(req, res, pathname, auth, config, helpers) {
  const { ncRequest, readJsonBody, sendJson, runWithConcurrency, extractUpstreamError } = helpers;

  // 1. GET /api/manage/shares — list active public share links (share_type === 3)
  if (pathname === "/api/manage/shares" && req.method === "GET") {
    try {
      const r = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "GET",
        "/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json",
        { headers: { Accept: "application/json", "OCS-APIRequest": "true" } },
      );
      if (r.status < 200 || r.status >= 300) {
        sendJson(res, r.status || 502, { error: extractUpstreamError(r, "读取分享链接失败") }, {}, req);
        return true;
      }
      const parsed = JSON.parse(r.buf.toString("utf8"));
      const raw = Array.isArray(parsed?.ocs?.data) ? parsed.ocs.data : [];
      const items = raw
        .filter((s) => Number(s?.share_type) === 3 && s?.url)
        .map((s) => ({
          id: String(s.id),
          token: String(s.token || ""),
          url: String(s.url),
          path: String(s.path || ""),
          filename: path.posix.basename(String(s.path || "")) || String(s.file_target || ""),
          fileid: Number(s.item_source || 0) || 0,
          stime: Number(s.stime || 0) || 0,
          expiration: s.expiration ? String(s.expiration).slice(0, 10) : null,
          mimetype: String(s.mimetype || ""),
        }))
        .sort((a, b) => b.stime - a.stime);
      sendJson(res, 200, { items, total: items.length }, {}, req);
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "读取分享链接失败" }, {}, req);
    }
    return true;
  }

  // 2. DELETE /api/manage/shares/:id — revoke a share link
  const shareDeleteMatch = pathname.match(/^\/api\/manage\/shares\/(\d+)$/);
  if (shareDeleteMatch && req.method === "DELETE") {
    const shareId = shareDeleteMatch[1];
    try {
      const r = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "DELETE",
        `/ocs/v2.php/apps/files_sharing/api/v1/shares/${encodeURIComponent(shareId)}?format=json`,
        { headers: { Accept: "application/json", "OCS-APIRequest": "true" } },
      );
      if (r.status >= 200 && r.status < 300) {
        sendJson(res, 200, { ok: true, id: shareId }, {}, req);
      } else {
        sendJson(res, r.status || 502, { error: extractUpstreamError(r, "撤销分享链接失败") }, {}, req);
      }
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "撤销分享链接失败" }, {}, req);
    }
    return true;
  }

  // 3. POST /api/manage/trash/delete — permanently delete specified trash items
  if (pathname === "/api/manage/trash/delete" && req.method === "POST") {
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
          const delRes = await ncRequest(config.ncUrl, auth.authHeader, "DELETE", href);
          if (delRes.status >= 200 && delRes.status < 300) {
            succeeded.push(href);
          } else {
            failed.push({ href, error: extractUpstreamError(delRes, `HTTP ${delRes.status}`) });
          }
        } catch (e) {
          failed.push({ href, error: e?.message || "永久删除失败" });
        }
      });
      invalidateFeatureCaches(auth.user.id);
      sendJson(res, 200, { ok: failed.length === 0, succeeded, failed }, {}, req);
    } catch (err) {
      sendJson(res, 400, { error: err?.message || "永久删除失败" }, {}, req);
    }
    return true;
  }

  // 4. PUT /api/manage/people/:id — rename a Recognize face cluster
  const personMatch = pathname.match(/^\/api\/manage\/people\/(\d+)$/);
  if (personMatch && req.method === "PUT") {
    const clusterId = Number(personMatch[1]);
    try {
      const body = await readJsonBody(req);
      const title = String(body.name || body.title || "").trim();
      if (!title || title.length > 64) {
        sendJson(res, 400, { error: "人物名称不能为空且不超过 64 字" }, {}, req);
        return true;
      }
      const r = await ncRequest(
        config.ncUrl,
        auth.authHeader,
        "PUT",
        `/ocs/v2.php/apps/recognize/api/v1/faces/clusters/${clusterId}?format=json`,
        {
          body: { title },
          headers: { Accept: "application/json", "OCS-APIRequest": "true" },
        },
      );
      if (r.status >= 200 && r.status < 300) {
        sendJson(res, 200, { ok: true, id: clusterId, name: title }, {}, req);
      } else {
        // Fallback to Memories/Recognize non-OCS endpoint
        const r2 = await ncRequest(
          config.ncUrl,
          auth.authHeader,
          "PUT",
          `/apps/recognize/api/faces/clusters/${clusterId}`,
          { body: { title }, headers: { Accept: "application/json" } },
        );
        if (r2.status >= 200 && r2.status < 300) {
          sendJson(res, 200, { ok: true, id: clusterId, name: title }, {}, req);
        } else {
          sendJson(
            res,
            r2.status || r.status || 502,
            { error: extractUpstreamError(r2, "当前 Nextcloud Recognize 版本不支持直接重命名人物") },
            {},
            req,
          );
        }
      }
    } catch (err) {
      sendJson(res, 502, { error: err?.message || "重命名人物失败" }, {}, req);
    }
    return true;
  }

  return false;
}
