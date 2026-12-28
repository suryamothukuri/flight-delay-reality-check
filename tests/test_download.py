"""Downloader behaviour against a fake HTTP server."""

from __future__ import annotations

import gzip
import logging
from collections.abc import Callable
from pathlib import Path

import download_data as dd
import httpx
import pytest
from conftest import bts_csv, zip_bytes

from flight_check.config import BTS_SUBDIR, Month, canonical_zip_name

JAN = Month(2025, 1)
ONE_MONTH = ["--start", "2025-01", "--end", "2025-01"]
PLAIN = canonical_zip_name(JAN)
PARENS = PLAIN.replace("Beginning_January_2018", "(Beginning_January_2018)")
GOOD_ZIP = zip_bytes(bts_csv([{}]))
AIRPORTS = b"id,iata_code,latitude_deg,longitude_deg\n1,ATL,33.6,-84.4\n"
OUTAGE = "<html><body>TranStats is under maintenance</body></html>"

Handler = Callable[[httpx.Request], httpx.Response]


def index_page(*names: str) -> httpx.Response:
    links = "".join(f'<A HREF="/PREZIP/{name}">{name}</A><br>' for name in names)
    return httpx.Response(200, html=f"<html><pre>{links}</pre></html>")


def zip_response(content: bytes = GOOD_ZIP) -> httpx.Response:
    return httpx.Response(
        200, content=content, headers={"Content-Type": "application/x-zip-compressed"}
    )


class Site:
    """Fake TranStats and OurAirports. Records requested paths and waits."""

    def __init__(self, tmp_path: Path) -> None:
        self.raw = tmp_path / "raw"
        self.requests: list[str] = []
        self.waits: list[float] = []
        self.index: Handler = lambda _: index_page(PLAIN)
        self.zip: Handler = lambda _: zip_response()
        self.airports: Handler = lambda _: httpx.Response(
            200, content=AIRPORTS, headers={"Content-Type": "text/csv"}
        )

    @property
    def zip_path(self) -> Path:
        return self.raw / BTS_SUBDIR / PLAIN

    def _handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.requests.append(path)
        if path.endswith("airports.csv"):
            return self.airports(request)
        return self.index(request) if path.endswith("/PREZIP/") else self.zip(request)

    def run(self, *args: str) -> int:
        with httpx.Client(
            transport=httpx.MockTransport(self._handle), follow_redirects=True
        ) as client:
            return dd.main(
                [*ONE_MONTH, *args], client=client, raw_dir=self.raw, sleep=self.waits.append
            )

    def bts_requests(self) -> list[str]:
        return [path for path in self.requests if "PREZIP" in path]


@pytest.fixture
def site(tmp_path: Path) -> Site:
    return Site(tmp_path)


def no_parts(site: Site) -> bool:
    return not list(site.raw.rglob("*.part"))


@pytest.mark.parametrize("name", [PLAIN, PARENS, PARENS.replace("(", "%28").replace(")", "%29")])
def test_index_accepts_both_spellings_and_relative_links(name: str) -> None:
    hrefs = [
        f"/PREZIP/{name}",
        "https://evil.example/PREZIP/" + PLAIN.replace("_1.zip", "_2.zip"),
        "/PREZIP/On_Time_Reporting_Carrier_On_Time_Performance_1987_present_2025_1.zip",
        "/",
    ]
    html = "".join(f'<a href="{href}">x</a>' for href in hrefs)
    links = dd.parse_index(html, dd.PREZIP_INDEX_URL)
    assert links == {JAN: f"https://transtats.bts.gov/PREZIP/{name}"}


def test_download_then_rerun_is_idempotent(site: Site) -> None:
    assert site.run() == 0
    assert site.zip_path.read_bytes() == GOOD_ZIP
    manifest = dd.Manifest.load(site.raw / "manifest.json")
    assert manifest.files[f"bts/{PLAIN}"].sha256 == dd.sha256_of(site.zip_path)
    assert no_parts(site)

    site.requests.clear()
    assert site.run() == 0
    assert site.requests == []  # not even the index


@pytest.mark.parametrize("name", [PLAIN, PARENS])
def test_valid_zip_placed_by_hand_is_adopted_without_requests(site: Site, name: str) -> None:
    path = site.raw / BTS_SUBDIR / name
    path.parent.mkdir(parents=True)
    path.write_bytes(GOOD_ZIP)
    assert site.run() == 0
    assert site.bts_requests() == []
    assert f"bts/{name}" in dd.Manifest.load(site.raw / "manifest.json").files


def test_corrupt_existing_zip_is_replaced(site: Site) -> None:
    site.zip_path.parent.mkdir(parents=True)
    site.zip_path.write_bytes(OUTAGE.encode())
    assert site.run() == 0
    assert site.zip_path.read_bytes() == GOOD_ZIP


@pytest.mark.parametrize(
    "response",
    [
        lambda _: httpx.Response(200, html=OUTAGE),
        # HTML mislabelled as a ZIP
        lambda _: zip_response(OUTAGE.encode()),
        lambda _: zip_response(b"not a zip"),
        lambda _: zip_response(GOOD_ZIP[: len(GOOD_ZIP) // 2]),
        lambda _: httpx.Response(503),
        lambda _: httpx.Response(404),
    ],
    ids=["html", "mislabelled-html", "garbage", "truncated", "503", "404"],
)
def test_failed_force_never_damages_the_existing_file(site: Site, response: Handler) -> None:
    assert site.run() == 0
    site.zip = response
    assert site.run("--force") == 1
    assert site.zip_path.read_bytes() == GOOD_ZIP
    assert no_parts(site)


def test_maintenance_index_prints_manual_steps(
    site: Site, caplog: pytest.LogCaptureFixture
) -> None:
    site.index = lambda _: httpx.Response(200, html=OUTAGE)
    with caplog.at_level(logging.INFO):
        assert site.run() == 1
    assert "download by hand" in caplog.text
    assert PLAIN in caplog.text
    assert str(site.zip_path.parent) in caplog.text
    assert not site.zip_path.exists()


def test_retries_transient_errors_then_succeeds(site: Site) -> None:
    replies = iter([httpx.Response(503, headers={"Retry-After": "7"}), None, zip_response()])

    def flaky(request: httpx.Request) -> httpx.Response:
        reply = next(replies)
        if reply is None:
            raise httpx.ReadTimeout("slow", request=request)
        return reply

    site.zip = flaky
    assert site.run() == 0
    assert site.waits[0] == 7
    assert len(site.waits) == 2


def test_does_not_retry_404_and_gives_up_on_503(site: Site) -> None:
    site.zip = lambda _: httpx.Response(404)
    assert site.run() == 1
    assert len(site.bts_requests()) == 2  # the index and one attempt
    site.requests.clear()
    site.zip = lambda _: httpx.Response(503)
    assert site.run() == 1
    assert len(site.bts_requests()) == 1 + dd.MAX_ATTEMPTS


def test_short_body_is_detected(site: Site) -> None:
    site.zip = lambda _: httpx.Response(
        200,
        stream=httpx.ByteStream(GOOD_ZIP),
        headers={"Content-Type": "application/zip", "Content-Length": str(len(GOOD_ZIP) + 1)},
    )
    assert site.run() == 1
    assert len(site.waits) == dd.MAX_ATTEMPTS - 1


def test_content_length_is_ignored_for_compressed_transfers(site: Site) -> None:
    body = gzip.compress(AIRPORTS)
    assert len(body) != len(AIRPORTS)
    site.airports = lambda _: httpx.Response(
        200,
        stream=httpx.ByteStream(body),
        headers={
            "Content-Type": "text/csv",
            "Content-Encoding": "gzip",
            "Content-Length": str(len(body)),
        },
    )
    assert site.run("--only-airports") == 0
    assert (site.raw / "ourairports" / "airports.csv").read_bytes() == AIRPORTS


def test_dry_run_reads_only_the_index_and_writes_nothing(site: Site) -> None:
    assert site.run("--dry-run") == 0
    assert site.requests == ["/PREZIP/"]
    assert not site.raw.exists()


def test_only_airports_skips_bts(site: Site) -> None:
    assert site.run("--only-airports") == 0
    assert site.bts_requests() == []


@pytest.mark.parametrize("content", [b"id,name\n1,x\n", AIRPORTS.splitlines()[0] + b"\n"])
def test_bad_airports_file_is_rejected(site: Site, content: bytes) -> None:
    site.airports = lambda _: httpx.Response(200, content=content)
    assert site.run("--only-airports") == 1
    assert not (site.raw / "ourairports" / "airports.csv").exists()


def test_unlisted_month_fails_but_the_rest_download(site: Site) -> None:
    assert site.run("--end", "2025-02") == 1
    assert site.zip_path.exists()


def test_range_outside_the_locked_window_is_refused(site: Site) -> None:
    with pytest.raises(SystemExit):
        site.run("--start", "2024-12")
    assert site.requests == []


def test_corrupt_manifest_is_reported(site: Site) -> None:
    site.raw.mkdir()
    (site.raw / "manifest.json").write_text("{oops")
    assert site.run() == 1
    assert site.requests == []
