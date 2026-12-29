"""Group exact copies and visually similar photos for human review."""
import sqlite3
from collections import defaultdict
from datetime import datetime
from typing import Any, Dict, List, Tuple

SCHEMA = """
CREATE TABLE IF NOT EXISTS photo_hash (
    fileid INTEGER PRIMARY KEY,
    rel_path TEXT NOT NULL,
    datetaken TEXT NOT NULL DEFAULT '',
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0,
    etag TEXT NOT NULL DEFAULT '',
    sha256 TEXT NOT NULL DEFAULT '',
    dhash TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS dup_groups (
    group_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    item_count INTEGER NOT NULL,
    reclaimable_bytes INTEGER NOT NULL DEFAULT 0,
    best_fileid INTEGER NOT NULL,
    avg_distance REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dup_group_members (
    group_id TEXT NOT NULL,
    fileid INTEGER NOT NULL,
    is_best INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, fileid)
);
CREATE INDEX IF NOT EXISTS idx_dup_members_group ON dup_group_members(group_id);
CREATE INDEX IF NOT EXISTS idx_photo_hash_sha ON photo_hash(sha256);
"""


def hamming(a: int, b: int) -> int:
    return (a ^ b).bit_count()


def parse_dt_epoch(dt: str) -> int:
    if not dt:
        return 0
    try:
        return int(datetime.strptime(dt[:19], "%Y-%m-%d %H:%M:%S").timestamp())
    except ValueError:
        return 0


def choose_best(items: List[Dict[str, Any]]) -> Dict[str, Any]:
    # Prefer highest pixel count, then largest file size, then shortest path
    return max(
        items,
        key=lambda x: (
            x["w"] * x["h"],
            x["size"],
            -len(x["rel_path"]),
            -x["fileid"],
        ),
    )


def rebuild_groups(conn: sqlite3.Connection, max_dist: int = 6) -> Tuple[int, int, int]:
    rows = conn.execute(
        "SELECT fileid, rel_path, datetaken, width, height, size, etag, sha256, dhash FROM photo_hash"
    ).fetchall()
    items = [
        {
            "fileid": int(r[0]),
            "rel_path": str(r[1]),
            "datetaken": str(r[2] or ""),
            "epoch": parse_dt_epoch(str(r[2] or "")),
            "w": int(r[3] or 0),
            "h": int(r[4] or 0),
            "size": int(r[5] or 0),
            "etag": str(r[6] or ""),
            "sha256": str(r[7] or ""),
            "dhash": str(r[8] or ""),
            "dhash_int": int(r[8], 16) if r[8] and len(r[8]) == 16 else None,
        }
        for r in rows
    ]

    groups_to_insert: List[Tuple[str, str, int, int, int, float]] = []
    members_to_insert: List[Tuple[str, int, int]] = []

    # 1. Exact duplicates by SHA-256
    by_sha: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for it in items:
        if it["sha256"]:
            by_sha[it["sha256"]].append(it)

    exact_member_ids = set()
    exact_groups = 0
    reclaimable_total = 0

    for sha, grp in by_sha.items():
        if len(grp) < 2:
            continue
        exact_groups += 1
        best = choose_best(grp)
        reclaim = sum(x["size"] for x in grp) - best["size"]
        reclaimable_total += max(0, reclaim)
        gid = f"exact-{sha[:12]}"
        groups_to_insert.append((gid, "exact", len(grp), max(0, reclaim), best["fileid"], 0.0))
        for x in grp:
            exact_member_ids.add(x["fileid"])
            members_to_insert.append((gid, x["fileid"], 1 if x["fileid"] == best["fileid"] else 0))

    # 2. Similar / burst shots by 4-band LSH on 64-bit dHash
    # Avoid overlapping exact and similar groups
    candidates: List[Dict[str, Any]] = [
        it for it in items if it["fileid"] not in exact_member_ids and it["dhash_int"] is not None
    ]

    parent = {it["fileid"]: it["fileid"] for it in candidates}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    # 4 bands of 16 bits each (pigeonhole: Hamming <= 3 guaranteed, <= 6 very high recall)
    buckets: List[Dict[int, List[int]]] = [defaultdict(list) for _ in range(4)]
    for idx, it in enumerate(candidates):
        val = it["dhash_int"]
        for band in range(4):
            key = (val >> (band * 16)) & 0xFFFF
            buckets[band][key].append(idx)

    seen_pairs = set()
    for band in range(4):
        for idxs in buckets[band].values():
            if len(idxs) < 2 or len(idxs) > 400:
                continue
            for i in range(len(idxs)):
                a = candidates[idxs[i]]
                for j in range(i + 1, len(idxs)):
                    b = candidates[idxs[j]]
                    pair = (a["fileid"], b["fileid"]) if a["fileid"] < b["fileid"] else (b["fileid"], a["fileid"])
                    if pair in seen_pairs:
                        continue
                    seen_pairs.add(pair)
                    dist = hamming(a["dhash_int"], b["dhash_int"])
                    if dist <= max_dist:
                        # For moderate distance (4..6), require same day or within 24h to prevent unrelated scenes
                        if dist <= 3 or (a["epoch"] > 0 and b["epoch"] > 0 and abs(a["epoch"] - b["epoch"]) <= 86400):
                            union(a["fileid"], b["fileid"])

    by_root: Dict[int, List[Dict[str, Any]]] = defaultdict(list)
    for it in candidates:
        by_root[find(it["fileid"])].append(it)

    similar_groups = 0
    for root, grp in by_root.items():
        if len(grp) < 2:
            continue
        # Cap huge burst clusters to keep UI snappy
        if len(grp) > 30:
            grp = sorted(grp, key=lambda x: x["epoch"])[:30]
        similar_groups += 1
        best = choose_best(grp)
        reclaim = sum(x["size"] for x in grp) - best["size"]
        reclaimable_total += max(0, reclaim)
        dists = [
            hamming(best["dhash_int"], x["dhash_int"])
            for x in grp
            if x["fileid"] != best["fileid"]
        ]
        avg_dist = round(sum(dists) / max(1, len(dists)), 2)
        gid = f"similar-{root}"
        groups_to_insert.append((gid, "similar", len(grp), max(0, reclaim), best["fileid"], avg_dist))
        for x in grp:
            members_to_insert.append((gid, x["fileid"], 1 if x["fileid"] == best["fileid"] else 0))

    conn.execute("DELETE FROM dup_group_members")
    conn.execute("DELETE FROM dup_groups")
    conn.executemany(
        "INSERT INTO dup_groups(group_id, kind, item_count, reclaimable_bytes, best_fileid, avg_distance) VALUES (?, ?, ?, ?, ?, ?)",
        groups_to_insert,
    )
    conn.executemany(
        "INSERT INTO dup_group_members(group_id, fileid, is_best) VALUES (?, ?, ?)",
        members_to_insert,
    )
    return exact_groups, similar_groups, reclaimable_total
