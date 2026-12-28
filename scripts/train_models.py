"""Train and test the booking-time models, and write ``model_eval.json``.

Usage: ``python scripts/train_models.py [--db data/flight_check.duckdb] [--out data/exports]``

The database is opened read-only and no trained model is saved.
"""

from __future__ import annotations

import argparse
import logging
import sys
from collections.abc import Sequence
from pathlib import Path

from flight_check import exports, modeling
from flight_check.config import DB_PATH, EXPORTS_DIR, MODEL_DUCKDB_MEMORY, MODEL_EVAL_NAME

log = logging.getLogger("train_models")


def main(argv: Sequence[str] | None = None) -> int:
    """Command-line entry point. Nothing is written unless every check passes."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--db", type=Path, default=DB_PATH)
    parser.add_argument("--out", type=Path, default=EXPORTS_DIR)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if not args.db.exists():
        log.error("no database at %s", args.db)
        return 1

    con = exports.open_readonly(args.db)
    try:
        con.execute(f"SET memory_limit = '{MODEL_DUCKDB_MEMORY}'")
        result = modeling.build_model_eval(con)
        tails = exports.published_tails(con, [result])
    finally:
        con.close()
    if tails:
        log.error("tail numbers in the output: %s", ", ".join(tails[:5]))
        return 1
    try:
        size = exports.write_file(result, args.out / MODEL_EVAL_NAME)
    except exports.ExportError as exc:
        log.error("%s", exc)
        return 1
    log.info("%s: %.0f KB (%.0f KB gzip)", size.path, size.size / 1e3, size.gzip_size / 1e3)
    return 0


if __name__ == "__main__":
    sys.exit(main())
