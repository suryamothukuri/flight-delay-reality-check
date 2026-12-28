"""Build the site's JSON files from the flights database, which is opened read-only.

Usage: ``python scripts/build_exports.py [--db data/flight_check.duckdb] [--out data/exports]``
"""

from __future__ import annotations

import argparse
import logging
import sys
from collections.abc import Sequence
from pathlib import Path

from flight_check import exports
from flight_check.config import DB_PATH, EXPORTS_DIR, MODEL_EVAL_NAME

log = logging.getLogger("build_exports")


def main(argv: Sequence[str] | None = None) -> int:
    """Command-line entry point. Nothing is written unless every check passes."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--db", type=Path, default=DB_PATH)
    parser.add_argument("--out", type=Path, default=EXPORTS_DIR)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    if not args.db.exists():
        log.error("no database at %s", args.db)
        return 1

    con = exports.open_readonly(args.db)
    try:
        files = exports.build_all(con)
        checks = exports.reconcile(con, files)
    finally:
        con.close()
    failed = [check for check in checks if not check.ok]
    for check in checks:
        if check.ok:
            log.info("ok   %s: %s", check.name, check.actual)
        else:
            log.error("FAIL %s: expected %s, got %s", check.name, check.expected, check.actual)
    if failed:
        log.error("%d of %d checks failed; nothing written", len(failed), len(checks))
        return 1

    try:
        sizes = exports.write_all(files, args.out)
    except exports.ExportError as exc:
        log.error("%s", exc)
        return 1
    for item in sorted(sizes, key=lambda s: -s.size)[:5]:
        log.info("%s: %.2f MB (%.2f MB gzip)", item.path, item.size / 1e6, item.gzip_size / 1e6)
    log.info(
        "%d files, %.1f MB total (%.1f MB gzip), %d checks passed",
        len(sizes),
        sum(s.size for s in sizes) / 1e6,
        sum(s.gzip_size for s in sizes) / 1e6,
        len(checks),
    )
    if (args.out / MODEL_EVAL_NAME).exists():
        log.info("kept %s; rerun train_models.py if the data changed", MODEL_EVAL_NAME)
    return 0


if __name__ == "__main__":
    sys.exit(main())
