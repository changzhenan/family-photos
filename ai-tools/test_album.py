"""Synthetic tests. Never connect to a real account."""
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from PIL import Image

import album
import recognition as ai
from nextcloud import Nextcloud, Photo


class Tests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.cfg = json.loads((ai.HERE / "config.example.json").read_text())
        self.cfg["user"] = "sample"
        self.nc = Nextcloud(self.cfg, "unused")
        self.addCleanup(self.nc.session.close)
        self.photos = [Photo(i, f"Photos/旅行/{i}.png", '"v1"', "") for i in (1, 2)]
        buf = io.BytesIO()
        Image.new("RGB", (12, 12), "green").save(buf, "PNG")
        self.nc.download = Mock(return_value=buf.getvalue())
        self.nc.apply = Mock()
        self.args = SimpleNamespace(task="duplicates", limit=0, force=False, apply=False)

    def db(self, task):
        self.args.task = task
        db = album.open_index(self.root / task, task, self.nc)
        self.addCleanup(db.close)
        return db

    def sync(self, db, model=None):
        self.nc.photos = lambda: iter(self.photos)
        self.assertEqual(album.run(db, self.nc, self.args, self.cfg, model), 0)

    def test_dav(self):
        body = b'<d:multistatus xmlns:d="DAV:" xmlns:o="http://owncloud.org/ns">' \
               b'<d:response><d:href>/remote.php/dav/files/sample/Photos/a%20b.png</d:href>' \
               b'<d:propstat><d:prop><d:getcontenttype>image/png</d:getcontenttype>' \
               b'<o:fileid>7</o:fileid></d:prop><d:status>HTTP/1.1 200 OK</d:status>' \
               b'</d:propstat></d:response></d:multistatus>'
        self.nc.request = Mock(return_value=SimpleNamespace(content=body))
        self.assertEqual(list(self.nc.photos()), [Photo(7, "Photos/a b.png", "", "")])

    def test_duplicates(self):
        db = self.db("duplicates")
        self.sync(db)
        self.sync(db)
        self.assertEqual(self.nc.download.call_count, 2)
        self.assertEqual(db.execute("SELECT kind,item_count FROM dup_groups").fetchone(), ("exact", 2))
        self.photos.pop()
        self.args.limit = 1
        self.sync(db)
        self.assertEqual(db.execute("SELECT count(*) FROM photo_hash").fetchone()[0], 2)
        self.args.limit = 0
        self.sync(db)
        self.assertIsNone(db.execute("SELECT * FROM dup_groups").fetchone())
        self.nc.user = "other"
        with self.assertRaises(ValueError):
            self.db("duplicates")

    def test_local_classifier(self):
        with patch.object(ai.requests, "Session") as factory:
            client = factory.return_value.__enter__.return_value
            response = client.post.return_value
            for score, expected in [(0.99, {"重要证件"}), (0.2, set())]:
                response.json.return_value = {"response": json.dumps({
                    "label": "重要证件", "confidence": score})}
                self.assertEqual(ai.classify(Image.new("RGB", (20, 20)), self.cfg), expected)
                self.assertEqual(client.post.call_args.args[0], "http://127.0.0.1:11434/api/generate")
                self.assertFalse(client.post.call_args.kwargs["allow_redirects"])

    def test_tag_api(self):
        nc = Nextcloud(self.cfg, "unused")
        self.addCleanup(nc.session.close)
        nc.list_tags = Mock(side_effect=[{}, {"旅行": 7}])
        nc.request = Mock()
        nc.apply(self.photos[0], ["旅行"])
        self.assertEqual(nc.request.call_count, 2)
        nc.request.assert_called_with("PATCH", "/apps/memories/api/tags/set/1",
                                      json={"add": [7], "remove": []})

    def test_proposals(self):
        db = self.db("rules")
        self.sync(db)
        self.nc.apply.assert_not_called()
        self.photos[1] = Photo(2, "Photos/b.png", '"v2"', "")
        self.args.apply = True
        self.sync(db)
        self.sync(db)
        self.nc.apply.assert_called_once_with(self.photos[0], ["旅行回忆"])

    def test_labels(self):
        self.assertIn("亲子", ai.relationships({"A", "B"}, self.cfg))
        self.assertNotIn("亲子", ai.relationships({"A"}, self.cfg))
        self.cfg["places"] = [dict(lat=0, lon=0, radius_m=100, tag="地点")]
        self.cfg["periods"] = [dict(start="2020-01-01", end="2020-12-31", tag="阶段")]
        self.assertEqual(ai.rules(self.cfg, "", "2020-03-01", (0, 0)), {"地点", "阶段"})

    def test_indexes(self):
        db = self.db("ocr")
        with patch.object(ai, "ocr", return_value="sample"):
            self.sync(db)
        self.assertEqual(db.execute("SELECT ocr_text FROM photo_ocr").fetchone()[0], "sample")
        db = self.db("semantic")
        self.sync(db, SimpleNamespace(encode=lambda im: bytes(1536)))
        self.assertEqual(db.execute("SELECT length(embedding) FROM photo_embeddings").fetchone()[0], 1536)


if __name__ == "__main__":
    unittest.main()
