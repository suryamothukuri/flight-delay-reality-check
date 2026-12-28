"""Download BTS Marketing Carrier ZIPs and OurAirports metadata into data/raw.

Every file is written to a ``.part`` file and validated before it replaces anything, so an
outage page or interrupted transfer never damages a good file.

Usage: ``python scripts/download_data.py --start 2025-01 --end 2025-01 [--dry-run]``
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import logging
import os
import random
import sys
import time
import zipfile
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import TypeVar
from urllib.parse import unquote, urljoin, urlsplit

import httpx
from pydantic import BaseModel, Field, ValidationError

from flight_check.config import (
    AIRPORTS_RELPATH,
    AIRPORTS_URL,
    BTS_SUBDIR,
    END_MONTH,
    MANIFEST_NAME,
    PREZIP_INDEX_URL,
    RAW_DIR,
    START_MONTH,
    Month,
    canonical_zip_name,
    month_from_zip_name,
    month_range,
)
from flight_check.ingest import IngestError, clean_header, require_columns, single_csv_member

log = logging.getLogger("download_data")

T = TypeVar("T")
Sleep = Callable[[float], None]

MAX_ATTEMPTS = 4
MAX_WAIT_SECONDS = 60.0
USER_AGENT = "flight-check-downloader/0.1"
AIRPORT_HEADER = ("iata_code", "latitude_deg", "longitude_deg")


class DownloadError(Exception):
    """A file could not be fetched or failed validation."""


class SourceUnavailableError(DownloadError):
    """The source is down or serving a maintenance page."""


class TransientError(Exception):
    """A failure worth retrying."""

    def __init__(self, message: str, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.retry_after = retry_after


class ManifestEntry(BaseModel):
    """What was downloaded, from where, and its checksum."""

    sha256: str
    size_bytes: int
    recorded_at: datetime
    source_url: str | None = None  # None when the file was placed by hand
    last_modified: str | None = None


class Manifest(BaseModel):
    """Checksum log keyed by path relative to the raw-data directory."""

    files: dict[str, ManifestEntry] = Field(default_factory=dict)

    @classmethod
    def load(cls, path: Path) -> Manifest:
        """Read the manifest; a missing file is empty, a corrupt one raises."""
        if not path.exists():
            return cls()
        try:
            return cls.model_validate_json(path.read_text(encoding="utf-8"))
        except ValidationError as exc:
            raise DownloadError(
                f"{path} is corrupt. Delete it and re-run: valid files are re-registered."
            ) from exc

    def save(self, path: Path) -> None:
        """Write atomically."""
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(path.name + ".part")
        part.write_text(self.model_dump_json(indent=2) + "\n", encoding="utf-8")
        os.replace(part, path)


# --- Validation ---
def sha256_of(path: Path) -> str:
    """Checksum a file without reading it all into memory."""
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def validate_zip(path: Path) -> None:
    """Raise ``DownloadError`` unless path is an intact ZIP holding exactly one CSV."""
    if not zipfile.is_zipfile(path):
        raise DownloadError(f"{path.name} is not a ZIP file")
    try:
        with zipfile.ZipFile(path) as archive:
            single_csv_member(archive)
            damaged = archive.testzip()
    except (IngestError, zipfile.BadZipFile, EOFError, OSError) as exc:
        raise DownloadError(f"{path.name}: {exc}") from exc
    if damaged:
        raise DownloadError(f"{path.name}: checksum mismatch in {damaged}")


def validate_airports(path: Path) -> None:
    """Raise ``DownloadError`` unless path looks like the OurAirports CSV."""
    try:
        with path.open(encoding="utf-8", newline="") as handle:
            require_columns(clean_header(handle.readline()), AIRPORT_HEADER, path.name)
            if next(csv.reader(handle), None) is None:
                raise DownloadError(f"{path.name} has no data rows")
    except (IngestError, UnicodeError, csv.Error) as exc:
        raise DownloadError(f"{path.name}: {exc}") from exc


# --- HTTP ---
def with_retries(action: Callable[[], T], sleep: Sleep) -> T:
    """Run action, retrying transient failures with exponential backoff and jitter."""
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            return action()
        except (TransientError, httpx.TransportError) as exc:
            if attempt == MAX_ATTEMPTS:
                raise SourceUnavailableError(
                    f"gave up after {MAX_ATTEMPTS} attempts: {exc or type(exc).__name__}"
                ) from exc
            wait = 2.0**attempt + random.uniform(0, 1)
            if isinstance(exc, TransientError) and exc.retry_after is not None:
                wait = exc.retry_after
            wait = min(wait, MAX_WAIT_SECONDS)
            log.warning("attempt %d failed (%s); retrying in %.0fs", attempt, exc, wait)
            sleep(wait)
    raise AssertionError("unreachable")


def check_status(response: httpx.Response) -> None:
    """Accept only 200; 429 and 5xx are retryable, anything else fails at once."""
    status = response.status_code
    if status == 429 or status >= 500:
        header = response.headers.get("Retry-After", "")
        raise TransientError(f"HTTP {status}", float(header) if header.isdecimal() else None)
    if status != 200:
        raise DownloadError(f"HTTP {status} for {response.url}")


def fetch_to_part(client: httpx.Client, url: str, part: Path) -> str | None:
    """Stream url to part, rejecting HTML and short reads. Returns Last-Modified."""
    with client.stream("GET", url, headers={"Accept-Encoding": "identity"}) as response:
        check_status(response)
        if "html" in response.headers.get("Content-Type", "").lower():
            raise SourceUnavailableError(f"got an HTML page instead of a file from {url}")
        received = 0
        first = True
        with part.open("wb") as handle:
            for chunk in response.iter_bytes():
                if first and chunk.lstrip()[:1] == b"<":
                    raise SourceUnavailableError(f"got markup instead of a file from {url}")
                first = first and not chunk.strip()
                handle.write(chunk)
                received += len(chunk)
        # With a compressed transfer, Content-Length counts encoded bytes, not these.
        encoding = response.headers.get("Content-Encoding", "identity").strip().lower()
        expected = response.headers.get("Content-Length")
        if expected is not None and encoding == "identity" and received != int(expected):
            raise TransientError(f"received {received} of {expected} bytes")
        return response.headers.get("Last-Modified")


def download(
    client: httpx.Client,
    url: str,
    target: Path,
    validate: Callable[[Path], None],
    sleep: Sleep,
) -> ManifestEntry:
    """Fetch url, validate it, and only then move it over target."""
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_name(target.name + ".part")
    try:
        last_modified = with_retries(lambda: fetch_to_part(client, url, part), sleep)
        validate(part)
        entry = ManifestEntry(
            sha256=sha256_of(part),
            size_bytes=part.stat().st_size,
            recorded_at=datetime.now(UTC),
            source_url=url,
            last_modified=last_modified,
        )
        os.replace(part, target)
        return entry
    finally:
        part.unlink(missing_ok=True)


class _LinkParser(HTMLParser):
    """Collect href values."""

    def __init__(self) -> None:
        super().__init__()
        self.hrefs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "a":
            self.hrefs += [value for name, value in attrs if name == "href" and value]


def parse_index(html: str, index_url: str) -> dict[Month, str]:
    """Map months to ZIP URLs, using the links exactly as listed and only on the same host."""
    parser = _LinkParser()
    parser.feed(html)
    base = urlsplit(index_url)
    links: dict[Month, str] = {}
    for href in parser.hrefs:
        url = urljoin(index_url, href)
        parts = urlsplit(url)
        if (parts.scheme, parts.netloc) != (base.scheme, base.netloc):
            continue
        month = month_from_zip_name(unquote(parts.path).rsplit("/", 1)[-1])
        if month:
            links[month] = url
    return links


def fetch_index(client: httpx.Client, sleep: Sleep) -> dict[Month, str]:
    """Read the PREZIP directory listing. No matching links means the site is not itself."""

    def get() -> httpx.Response:
        response = client.get(PREZIP_INDEX_URL)
        check_status(response)
        return response

    response = with_retries(get, sleep)
    links = parse_index(response.text, str(response.url))
    if not links:
        raise SourceUnavailableError(f"no Marketing Carrier ZIPs listed at {PREZIP_INDEX_URL}")
    return links


# --- Workflow ---
def is_current(
    path: Path, key: str, manifest: Manifest, validate: Callable[[Path], None]
) -> bool:
    """True if path is usable as is; valid files unknown to the manifest are adopted into it."""
    if not path.exists():
        return False
    digest = sha256_of(path)
    entry = manifest.files.get(key)
    if entry and entry.sha256 == digest:
        return True
    try:
        validate(path)
    except DownloadError as exc:
        log.warning("existing file is unusable: %s", exc)
        return False
    log.info("registering existing file %s", path.name)
    manifest.files[key] = ManifestEntry(
        sha256=digest, size_bytes=path.stat().st_size, recorded_at=datetime.now(UTC)
    )
    return True


def local_zip_path(bts_dir: Path, month: Month) -> Path:
    """Path for a month, reusing an existing file under either name spelling."""
    for path in sorted(bts_dir.glob("*.zip")):
        if month_from_zip_name(path.name) == month:
            return path
    return bts_dir / canonical_zip_name(month)


def manual_help(months: Sequence[Month], bts_dir: Path) -> str:
    """Instructions for when TranStats cannot serve the files."""
    names = "\n".join(f"    {canonical_zip_name(month)}" for month in months)
    return (
        "TranStats looks unavailable or under maintenance. Nothing valid was overwritten.\n"
        "Try again later, or download by hand:\n"
        f"  1. Open {PREZIP_INDEX_URL}\n"
        f"  2. Save these files (name may include parentheses):\n{names}\n"
        f"  3. Put them in {bts_dir}\n"
        "  4. Re-run this script: it validates and registers them."
    )


def sync_airports(
    client: httpx.Client,
    raw_dir: Path,
    manifest: Manifest,
    force: bool,
    dry_run: bool,
    sleep: Sleep,
) -> bool:
    """Ensure airports.csv is present. Returns False on failure."""
    target = raw_dir / AIRPORTS_RELPATH
    if not force and is_current(target, AIRPORTS_RELPATH, manifest, validate_airports):
        log.info("skip airports.csv (already valid)")
        return True
    if dry_run:
        log.info("would download %s", AIRPORTS_URL)
        return True
    try:
        entry = download(client, AIRPORTS_URL, target, validate_airports, sleep)
    except DownloadError as exc:
        log.error("airports.csv: %s", exc)
        return False
    manifest.files[AIRPORTS_RELPATH] = entry
    log.info("downloaded airports.csv (%d bytes)", entry.size_bytes)
    return True


def sync_bts(
    client: httpx.Client,
    raw_dir: Path,
    manifest: Manifest,
    months: Sequence[Month],
    force: bool,
    dry_run: bool,
    sleep: Sleep,
) -> bool:
    """Ensure every requested month is present. Returns False if any is not."""
    bts_dir = raw_dir / BTS_SUBDIR
    paths = {month: local_zip_path(bts_dir, month) for month in months}
    keys = {month: f"{BTS_SUBDIR}/{path.name}" for month, path in paths.items()}
    needed = []
    for month in months:
        if not force and is_current(paths[month], keys[month], manifest, validate_zip):
            log.info("skip %s (already valid)", month)
        else:
            needed.append(month)
    if not needed and not dry_run:
        return True

    try:
        links = fetch_index(client, sleep)
    except DownloadError as exc:
        log.error("PREZIP index: %s", exc)
        log.error(manual_help(needed or months, bts_dir))
        return False

    failed = [month for month in needed if month not in links]
    if failed:
        log.error("not listed by BTS: %s", ", ".join(map(str, failed)))
    available = [month for month in needed if month in links]
    for position, month in enumerate(available):
        if dry_run:
            log.info("would download %s", links[month])
            continue
        try:
            entry = download(client, links[month], paths[month], validate_zip, sleep)
        except SourceUnavailableError as exc:
            # The site itself is failing, so the remaining months would only fail too.
            log.error("%s: %s", month, exc)
            log.error(manual_help(available[position:], bts_dir))
            return False
        except DownloadError as exc:
            log.error("%s: %s", month, exc)
            failed.append(month)
            continue
        manifest.files[keys[month]] = entry
        manifest.save(raw_dir / MANIFEST_NAME)
        log.info("downloaded %s (%d bytes)", month, entry.size_bytes)
    if failed:
        log.error("incomplete, still missing: %s", ", ".join(map(str, sorted(failed))))
    return not failed


def main(
    argv: Sequence[str] | None = None,
    *,
    client: httpx.Client | None = None,
    raw_dir: Path = RAW_DIR,
    sleep: Sleep = time.sleep,
) -> int:
    """Command-line entry point. ``client``, ``raw_dir`` and ``sleep`` are test seams."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--start", type=Month.parse, default=START_MONTH, metavar="YYYY-MM")
    parser.add_argument("--end", type=Month.parse, default=END_MONTH, metavar="YYYY-MM")
    parser.add_argument("--dry-run", action="store_true", help="show the plan, write nothing")
    parser.add_argument("--only-airports", action="store_true", help="skip the BTS files")
    parser.add_argument("--force", action="store_true", help="download again even if valid")
    args = parser.parse_args(argv)
    try:
        months = month_range(args.start, args.end)
    except ValueError as exc:
        parser.error(str(exc))
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)

    manifest_path = raw_dir / MANIFEST_NAME
    try:
        manifest = Manifest.load(manifest_path)
    except DownloadError as exc:
        log.error("%s", exc)
        return 1
    before = manifest.model_copy(deep=True)
    own_client = client is None
    client = client or httpx.Client(
        headers={"User-Agent": USER_AGENT},
        timeout=httpx.Timeout(30.0, read=120.0),
        follow_redirects=True,
    )
    options = {"force": args.force, "dry_run": args.dry_run, "sleep": sleep}
    try:
        ok = sync_airports(client, raw_dir, manifest, **options)
        if not args.only_airports:
            ok = sync_bts(client, raw_dir, manifest, months, **options) and ok
    finally:
        if own_client:
            client.close()
        if not args.dry_run and manifest != before:
            manifest.save(manifest_path)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
