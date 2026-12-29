"""Rebuildable, single-account photo indexes and optional additive tagging."""
import argparse
import getpass
import hashlib
import io
import json
import os
import sqlite3
import sys
from contextlib import closing
from datetime import datetime
from email.utils import parsedate_to_datetime
from pathlib import Path

from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

import duplicates
import recognition as ai
from nextcloud import Nextcloud

register_heif_opener()
DATA = ai.HERE.parent / "family-photos" / "data"
TASKS = ("semantic", "ocr", "duplicates", "rules", "faces", "classify")
TAGS = TASKS[3:]
TABLES = {"semantic": "photo_embeddings", "ocr": "photo_ocr", "duplicates": "photo_hash"}


def open_index(path, task, nc):
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=15)
    existing = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    owner = (nc.url, nc.user, nc.folder)
    if existing and ("album_owner" not in existing or
                     db.execute("SELECT * FROM album_owner").fetchone() != owner):
        db.close()
        raise ValueError("Wrong account or legacy index. Choose a separate output directory.")
    if not existing:
        db.execute("CREATE TABLE album_owner(server TEXT,user_id TEXT,folder TEXT)")
        db.execute("INSERT INTO album_owner VALUES(?,?,?)", owner)
    if task == "duplicates":
        db.executescript(duplicates.SCHEMA)
    elif task in TAGS:
        db.execute("""CREATE TABLE IF NOT EXISTS proposals(
            fileid INTEGER PRIMARY KEY, rel_path TEXT, etag TEXT, labels TEXT, applied INTEGER)""")
    else:
        column = "embedding BLOB" if task == "semantic" else "ocr_text TEXT"
        db.execute(f"""CREATE TABLE IF NOT EXISTS {TABLES[task]}(
            fileid INTEGER PRIMARY KEY, rel_path TEXT, datetaken TEXT, width INTEGER,
            height INTEGER, etag TEXT, {column}, updated_at TEXT)""")
        if task == "semantic":
            db.execute("CREATE TABLE IF NOT EXISTS semantic_meta(key TEXT PRIMARY KEY,value TEXT)")
            db.executemany("INSERT OR REPLACE INTO semantic_meta VALUES (?,?)", [
                ("model_id", ai.SIGLIP.name), ("model_dir", str(ai.SIGLIP))])
    db.commit()
    return db


def capture_date(exif, modified):
    date = exif.get_ifd(34665).get(36867) or exif.get(306)
    if date:
        try:
            return datetime.strptime(date[:19], "%Y:%m:%d %H:%M:%S").isoformat(" ")
        except (TypeError, ValueError):
            pass
    return parsedate_to_datetime(modified).strftime("%Y-%m-%d %H:%M:%S") if modified else ""


def hash_image(image):
    pixels = list(image.convert("L").resize((9, 8), Image.Resampling.LANCZOS).tobytes())
    bits = sum((pixels[i] > pixels[i+1]) << (i-i//9) for i in range(72) if i % 9 != 8)
    return f"{bits:016x}"


def process(db, nc, photo, task, cfg, model):
    raw = nc.download(photo)
    with Image.open(io.BytesIO(raw)) as im:
        exif = im.getexif()
        date = capture_date(exif, photo.modified)
        point = ai.coordinates(exif) if task == "rules" else None
        image = ImageOps.exif_transpose(im).convert("RGB")
    row = (photo.id, photo.path, date, *image.size)
    now = datetime.now().isoformat(timespec="seconds")
    if task == "duplicates":
        db.execute("INSERT OR REPLACE INTO photo_hash VALUES(?,?,?,?,?,?,?,?,?,?)",
                   (*row, len(raw), photo.etag, hashlib.sha256(raw).hexdigest(), hash_image(image), now))
    elif task in TAGS:
        if task == "rules":
            tags = ai.rules(cfg, photo.path, date, point)
        elif task == "faces":
            tags = model.tags(image)
        else:
            tags = ai.classify(image, cfg)
        labels = sorted(tags)
        db.execute("INSERT OR REPLACE INTO proposals VALUES(?,?,?,?,?)",
                   (photo.id, photo.path, photo.etag, json.dumps(labels, ensure_ascii=False), False))
    else:
        value = model.encode(image) if task == "semantic" else ai.ocr(image)
        db.execute(f"INSERT OR REPLACE INTO {TABLES[task]} VALUES(?,?,?,?,?,?,?,?)",
                   (*row, photo.etag, value, now))


def run(db, nc, args, cfg, model=None):
    task = args.task
    table = TABLES.get(task, "proposals")
    tagged = task in TAGS
    done = {r[0]: r[1:] for r in db.execute(
        f"SELECT fileid,rel_path,etag,{'applied' if tagged else '0'} FROM {table}")}
    seen = set()
    count = failed = 0
    for photo in nc.photos():
        seen.add(photo.id)
        last = done.get(photo.id)
        cached = not args.force and photo.etag and last and last[:2] == (photo.path, photo.etag)
        if args.apply and not cached:
            continue  # Only apply previously reviewed, unchanged candidates.
        if cached and (not args.apply or last[2]):
            continue
        if args.limit and count >= args.limit:
            break
        count += 1
        try:
            with db:
                if cached:
                    labels, = db.execute("SELECT labels FROM proposals WHERE fileid=?", (photo.id,)).fetchone()
                    nc.apply(photo, json.loads(labels))
                    db.execute("UPDATE proposals SET applied=1 WHERE fileid=?", (photo.id,))
                else:
                    process(db, nc, photo, task, cfg, model)
        except Exception as exc:
            failed += 1
            print(f"Item {count} failed ({type(exc).__name__})", file=sys.stderr)
            if failed >= 5 and failed == count:
                raise RuntimeError("Repeated errors. Check dependencies and permissions.") from exc
        if count % 100 == 0:
            print(f"{task}: {count} processed", flush=True)
    # Never prune on trial runs, failed items or interrupted directory listings.
    with db:
        if not args.limit and not failed:
            db.executemany(f"DELETE FROM {table} WHERE fileid=?", [(i,) for i in done.keys() - seen])
        if task == "duplicates":
            exact, similar, _ = duplicates.rebuild_groups(db)
            print(f"Groups: exact={exact}, similar={similar}")
    print(f"{task}: processed={count}, failed={failed}")
    return int(bool(failed))


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("task", choices=TASKS)
    parser.add_argument("--limit", type=int, default=0, help="Maximum pending files (0 = unlimited)")
    parser.add_argument("--force", action="store_true", help="Recompute even with unchanged ETag")
    parser.add_argument("--apply", action="store_true", help="Add generated tags to Nextcloud")
    parser.add_argument("--output", type=Path, default=DATA)
    parser.add_argument("--config", type=Path, default=ai.HERE / "config.local.json")
    args = parser.parse_args()
    if args.limit < 0 or (args.apply and (args.task not in TAGS or args.force)):
        parser.error("Use nonnegative limits and --apply only for tagging tasks without --force")
    cfg = json.loads(args.config.read_text(encoding="utf-8"))
    if not cfg.get("user"):
        parser.error("Set user to the Nextcloud account ID in config.local.json")
    password = os.environ.pop("ALBUM_APP_PASSWORD", "") or getpass.getpass("Nextcloud app password: ")
    nc = Nextcloud(cfg, password)
    ai.RUNTIME.mkdir(exist_ok=True)
    model = None if args.apply else {"semantic": ai.Vision, "faces": lambda: ai.Faces(cfg)}.get(args.task, lambda: None)()
    db_path = args.output.resolve() / f"{args.task}_index.db"
    with closing(open_index(db_path, args.task, nc)) as db:
        return run(db, nc, args, cfg, model)


if __name__ == "__main__":
    sys.exit(main())
