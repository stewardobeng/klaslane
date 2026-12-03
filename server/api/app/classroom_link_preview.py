"""Fetch a bounded preview from public websites without forwarding a user's credentials."""
from __future__ import annotations

import asyncio
import ipaddress
import socket
from collections import OrderedDict
from dataclasses import dataclass
from html.parser import HTMLParser
from time import monotonic

import aiohttp
from aiohttp.abc import AbstractResolver, ResolveResult
from yarl import URL

HTML_TYPES = {"text/html", "application/xhtml+xml"}
IMAGE_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp"}
NAT64 = (ipaddress.ip_network("64:ff9b::/96"), ipaddress.ip_network("64:ff9b:1::/48"))
FETCH_SLOTS = asyncio.Semaphore(4)


def public_address(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    if not ip.is_global or ip.is_multicast or ip.is_reserved:
        return False
    return ip.version == 4 or not (
        ip.scope_id or ip.ipv4_mapped or ip.sixtofour or ip.teredo or any(ip in network for network in NAT64)
    )


def public_url(value: str) -> URL:
    if len(value) > 4096 or "\\" in value or any(ord(char) < 32 for char in value):
        raise ValueError("Invalid preview URL")
    url = URL(value)
    if (url.scheme, url.port) not in {("http", 80), ("https", 443)} or not url.raw_host or url.user is not None:
        raise ValueError("Preview requires a public HTTP(S) URL")
    host = url.raw_host.rstrip(".")
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        # Reject alternate numeric IPv4 spellings that some clients treat as literal addresses.
        try:
            socket.inet_aton(host)
        except OSError:
            return url.with_fragment(None)
        raise ValueError("Invalid numeric host") from None
    if not public_address(str(address)):
        raise ValueError("Preview host is not public")
    return url.with_fragment(None)


class PublicResolver(AbstractResolver):
    async def resolve(self, host: str, port: int = 0, family: socket.AddressFamily = socket.AF_UNSPEC):
        addresses = await asyncio.get_running_loop().getaddrinfo(host, port, family=family, type=socket.SOCK_STREAM)
        if not addresses or any(not public_address(sockaddr[0]) for _, _, _, _, sockaddr in addresses):
            raise OSError("Preview host is not public")
        # The connector dials these checked addresses directly and still verifies the original TLS hostname.
        return [
            ResolveResult(hostname=host, host=sockaddr[0], port=port, family=address_family,
                          proto=protocol, flags=socket.AI_NUMERICHOST)
            for address_family, _, protocol, _, sockaddr in addresses
        ]

    async def close(self) -> None:
        pass


async def fetch_preview(value: str, allowed_types: set[str], byte_limit: int, *, truncate: bool = False):
    async with asyncio.timeout(7), FETCH_SLOTS:
        connector = aiohttp.TCPConnector(resolver=PublicResolver(), use_dns_cache=False)
        async with aiohttp.ClientSession(connector=connector, cookie_jar=aiohttp.DummyCookieJar(),
                                         trust_env=False, auto_decompress=False,
                                         headers={"Accept-Encoding": "identity", "User-Agent": "Klaslane link preview"}) as session:
            for _ in range(4):
                url = public_url(value)
                async with session.get(url, allow_redirects=False) as response:
                    if response.status in (301, 302, 303, 307, 308):
                        location = response.headers.get("Location")
                        if not location:
                            break
                        value = str(url.join(URL(location)))
                        continue
                    if (response.status != 200 or response.content_type not in allowed_types
                            or response.headers.get("Content-Encoding", "identity").lower() != "identity"):
                        break
                    data = bytearray()
                    async for chunk in response.content.iter_chunked(16384):
                        data.extend(chunk)
                        if len(data) > byte_limit:
                            if not truncate:
                                raise ValueError("Preview exceeds its size limit")
                            del data[byte_limit:]
                            break
                    return bytes(data), response.content_type, response.charset, response.url
    raise ValueError("Website preview is unavailable")


@dataclass(frozen=True)
class LinkPreview:
    title: str | None = None
    description: str | None = None
    site_name: str | None = None
    image: str | None = None


class MetadataParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.metadata: dict[str, str] = {}
        self.title: list[str] = []
        self.in_title = False
        self.body_started = False

    def handle_starttag(self, tag, attrs):
        if tag == "body":
            self.body_started = True
        if self.body_started:
            return
        if tag == "title":
            self.in_title = True
        if tag == "meta":
            fields = dict(attrs)
            key = (fields.get("property") or fields.get("name") or "").lower()
            value = fields.get("content")
            if value and key in {
                "og:title", "og:description", "og:site_name", "og:image", "og:image:secure_url",
                "twitter:title", "twitter:description", "twitter:image", "description",
            }:
                self.metadata.setdefault(key, value)

    def handle_endtag(self, tag):
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if self.in_title and not self.body_started:
            self.title.append(data)


def parse_metadata(data: str, final_url: URL) -> LinkPreview:
    parser = MetadataParser()
    parser.feed(data)
    meta = parser.metadata

    def line(*values: str | None, limit: int) -> str | None:
        return next((clean[:limit] for value in values if value and (clean := " ".join(value.split()))), None)

    candidate = meta.get("og:image:secure_url") or meta.get("og:image") or meta.get("twitter:image")
    image = None
    if candidate:
        try:
            image = str(public_url(str(final_url.join(URL(candidate.strip())))))
        except ValueError:
            pass
    return LinkPreview(
        title=line(meta.get("og:title"), meta.get("twitter:title"), "".join(parser.title), limit=240),
        description=line(meta.get("og:description"), meta.get("twitter:description"), meta.get("description"), limit=600),
        site_name=line(meta.get("og:site_name"), limit=120), image=image,
    )


_CACHE: OrderedDict[str, tuple[float, LinkPreview]] = OrderedDict()
FETCH_ERRORS = (aiohttp.ClientError, OSError, ValueError, TimeoutError)


async def link_preview(url: str) -> LinkPreview:
    cached = _CACHE.get(url)
    if cached and cached[0] > monotonic():
        _CACHE.move_to_end(url)
        return cached[1]
    preview = LinkPreview()
    try:
        data, _, charset, final_url = await fetch_preview(url, HTML_TYPES, 256 * 1024, truncate=True)
        try:
            html = data.decode(charset or "utf-8", errors="replace")
        except LookupError:
            html = data.decode("utf-8", errors="replace")
        preview = parse_metadata(html, final_url)
    except FETCH_ERRORS:
        pass
    _CACHE[url] = (monotonic() + (1800 if preview != LinkPreview() else 300), preview)
    _CACHE.move_to_end(url)
    if len(_CACHE) > 256:
        _CACHE.popitem(last=False)
    return preview


def image_type(header: bytes) -> str | None:
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if header.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if header.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return "image/webp"
    return None
