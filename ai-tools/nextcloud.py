"""Single-account DAV reader. Credentials never go to a URL from a response."""
from dataclasses import dataclass
from urllib.parse import quote, unquote, urlsplit

import requests
from defusedxml import ElementTree as ET

DAV = "{DAV:}"
OC = "{http://owncloud.org/ns}"


@dataclass(frozen=True)
class Photo:
    id: int
    path: str
    etag: str
    modified: str


class Nextcloud:
    def __init__(self, cfg, password):
        self.url = cfg["url"].rstrip("/")
        parsed = urlsplit(self.url)
        if (not parsed.hostname or parsed.username or parsed.query or parsed.fragment or
                (parsed.scheme != "https" and not (parsed.scheme == "http" and
                 parsed.hostname in ("localhost", "127.0.0.1", "::1")))):
            raise ValueError("Use HTTPS or local HTTP")
        self.user = cfg["user"]
        self.folder = cfg["folder"].strip("/")
        for part in [self.user, *self.folder.split("/")]:
            if part in ("", ".", "..") or "/" in part or "\\" in part:
                raise ValueError("Invalid user or folder")
        self.session = requests.Session()
        self.session.trust_env = False
        self.session.headers.update({"OCS-APIRequest": "true"})
        self.session.auth = (self.user, password)
        self.root = "/remote.php/dav/files/" + quote(self.user, safe="") + "/"
        self.tags = None

    def request(self, method, path, **kwargs):
        resp = self.session.request(method, self.url + path, allow_redirects=False,
                                    timeout=(10, 120), **kwargs)
        if not 200 <= resp.status_code < 300:
            raise RuntimeError(f"Nextcloud {method} HTTP {resp.status_code}")
        return resp

    def properties(self, path, fields):
        body = ('<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">'
                '<d:prop>' + fields + '</d:prop></d:propfind>')
        resp = self.request("PROPFIND", path, data=body, headers={
            "Depth": "1", "Content-Type": "application/xml"})
        for row in ET.fromstring(resp.content).findall(DAV + "response"):
            href = unquote(urlsplit(row.findtext(DAV + "href")).path).rstrip("/")
            for stat in row.findall(DAV + "propstat"):
                if " 200 " in stat.findtext(DAV + "status", ""):
                    yield href, stat.find(DAV + "prop")
                    break
            else:
                raise RuntimeError("Incomplete DAV listing")

    def photos(self):
        pending = [self.folder]
        visited = set()
        prefix = unquote(urlsplit(self.url + self.root).path)
        while pending:
            folder = pending.pop()
            if folder in visited:
                continue
            visited.add(folder)
            base = prefix + folder
            for href, props in self.properties(self.root + quote(folder) + "/",
                    "<d:resourcetype/><d:getetag/><d:getlastmodified/>"
                    "<d:getcontenttype/><oc:fileid/>"):
                if href == base:
                    continue
                if not href.startswith(base + "/") or any(
                        part in ("", ".", "..") for part in href[len(base)+1:].split("/")):
                    raise RuntimeError("Unexpected DAV path")
                path = href[len(prefix):]
                if props.find(DAV + "resourcetype/" + DAV + "collection") is not None:
                    pending.append(path)
                elif props.findtext(DAV + "getcontenttype", "").startswith("image/"):
                    yield Photo(int(props.findtext(OC + "fileid")), path,
                                props.findtext(DAV + "getetag", ""),
                                props.findtext(DAV + "getlastmodified", ""))

    def download(self, photo):
        headers = {"If-Match": photo.etag} if photo.etag else {}
        return self.request("GET", self.root + quote(photo.path), headers=headers).content

    def list_tags(self):
        return {prop.findtext(OC + "display-name"): int(prop.findtext(OC + "id"))
                for _, prop in self.properties("/remote.php/dav/systemtags",
                                                "<oc:id/><oc:display-name/>")
                if prop.findtext(OC + "id")}

    def apply(self, photo, names):
        if not names:
            return
        if self.tags is None:
            self.tags = self.list_tags()
        for name in names:
            if name not in self.tags:
                self.request("POST", "/remote.php/dav/systemtags", json={
                    "name": name, "userVisible": True, "userAssignable": True})
                self.tags = self.list_tags()
        self.request("PATCH", f"/apps/memories/api/tags/set/{photo.id}",
                     json={"add": [self.tags[name] for name in names], "remove": []})
