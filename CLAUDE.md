# CLAUDE.md — Flight-Delay Reality Check

## Goal & Audience
Build an honest, everyday-problem data science project answering:
*"Is the airline actually to blame for your delay—or is it the route, time of day, hub, or weather?"*

Target rigor: early-career Data Scientist / Product Analyst (~1–1.5 years experience).
Prioritize clean data engineering, Simpson's paradox / fair route-matched comparisons,
strict zero-cost hosting (Cloudflare Pages Free + Workers AI Free later), and clear caveats
over academic complexity.

## Locked Scope (Phase 0–1)
- **Dataset:** U.S. DOT BTS *Marketing Carrier On-Time Performance* (`Jan 2025 – Oct 2026`,
  22 monthly files) via `https://transtats.bts.gov/PREZIP/`
  (ZIP names seen without parentheses:
  `On_Time_Marketing_Carrier_On_Time_Performance_Beginning_January_2018_YYYY_M.zip`; the name may
  also appear as `(Beginning_January_2018)`, so match both and use the index link as given).
- **Why Marketing Carrier:** `Marketing_Airline_Network` reflects the ticketed brand a traveler
  buys, while `Operating_Airline` tracks regional operators (keep both columns).
- **Airport Metadata:** OurAirports `airports.csv` from
  `https://davidmegginson.github.io/ourairports-data/airports.csv` (public domain).
  Keep `iso_country` in `US, PR, VI, GU, AS, MP`: BTS counts U.S. territories as domestic.
- **Local database:** `data/flight_check.duckdb` (path constant lives in `src/flight_check/config.py`).
- **Focus Scope for Exported Web JSONs:** Top 50 U.S. airports by departure volume in the
  loaded window (keeps chunked Cloudflare Pages JSON assets well under the 25 MiB per-file limit).

## Non-Negotiable Data & Engineering Rules
1. **No raw data in git:** `data/`, `*.duckdb`, `*.zip`, `.env`, and `.venv/` stay gitignored.
2. **Offline CI:** `pytest` and `ruff check .` must run with zero network calls, zero API keys,
   and no dependency on `data/` (use tiny synthetic fixtures in `tests/conftest.py`).
3. **Key time-handling quirks:**
   - BTS times are local 24-hour `hhmm` integers/strings; `2400` represents midnight rollover
     and must be parsed safely (never crash `strptime` or produce hour `24`).
   - Treat `ArrDel15` (`>= 15 min` arrival delay) as the BTS on-time cutoff, and compute a
     separate **`severe_or_cancel`** flag: `Cancelled == 1` OR `ArrDelay >= 180` (DOT's 3-hour
     domestic refund-eligibility threshold).
   - Keep `Diverted` and `Cancelled` distinct from operated delayed flights when computing delay
     percentiles (`p50`, `p90`, `p95`).
   - Use stable DOT identifiers (`OriginAirportID`, `DestAirportID`) alongside IATA codes where
     appropriate, and handle `null` delay-cause fields cleanly (`0` only for operated `ArrDel15 == 1`
     rows; never treat cancellations as zero-minute delays).
4. **Target leakage rule (for Phase 2 modeling):** Pre-departure models MUST exclude post-flight
   columns: `DepTime`, `DepDelay`, `ArrTime`, `ArrDelay`, `ArrDel15`, `ActualElapsedTime`,
   `AirTime`, `TaxiOut`, `TaxiIn`, `CarrierDelay`, `WeatherDelay`, `NASDelay`, `SecurityDelay`,
   `LateAircraftDelay`, `Cancelled`, `CancellationCode`, `Diverted`, `Tail_Number` (blank only on
   cancelled flights, so it reveals the outcome; keep it in DuckDB for the aircraft chains).
5. **Sample-size guard:** Flag any `(origin, dest, carrier, month/season, time_window)` cell
   with `n < 30` flights as `low_sample = true` so small-sample noise is muted in the UI.
6. **Documented domain caveats (expose in export metadata & UI Receipts sheet):**
   - `WeatherDelay` captures extreme weather only; non-extreme weather mixes into `NASDelay`.
   - Domestic nonstop flights only; delay causes are self-reported by carriers.
   - Structural carrier breaks inside `2025–2026` (Hawaiian→Alaska merger consolidation and
     Spirit shutdown) must be annotated in monthly trend metadata.
   - Upcoming `Jan 2027` Section 511(b) reclassification creates a future before/after schema
     break for `CarrierDelay`.

## Audit Findings (all 22 months, 14,281,621 flights)
- **Airports:** group and rank by DOT airport ID, using the `airport_departures` view. ID `14027`
  (West Palm Beach) changes code from `PBI` to `DJT` on `2026-08-01`. By departures, `SJU` is #48
  and in the Top 50; `PBI`/`DJT` is #53 and is not.
- **Hawaiian:** `HA` becomes `AS` in both airline columns on `2026-01-01`.
- **Spirit:** `NK` stops after `2026-05-01` (354 flights that day, 50 cancelled). Later scheduled
  flights are absent, not reported as cancelled.
- **Tail numbers:** `AS` tail numbers collide from `2026-01-01` through `2026-04-21`, because
  Hawaiian aircraft are reported with an `AS` suffix. Exclude all 97,252 `AS`-operated flights in
  that window from the aircraft chains (`AIRCRAFT_CHAIN_EXCLUSIONS`), but not from other statistics.
- **Causes:** 180 late flights are `causes_missing`: 179 all-zero (Southwest) and 1 blank (Frontier).
- **Duplicates:** 0 `Duplicate = 'Y'` rows.
- **Missing arrival:** one flown flight has no arrival record (`DL` JFK–MVY, `2025-09-06`). It counts
  as completed and not late, and is left out of `severe_3hr_cancel_rate`.
- **Schedule padding:** `is_plausible_schedule` drops 80 rows: 58 unusable `CRSElapsedTime` values
  and 22 above 3x the median for that route and direction.

## Planned Export Contracts (Phase 1 — keep Phase 0 DuckDB schema compatible)
1. `airports.json` — Top 50 airport metadata, lat/lon (`OurAirports`), volume, hub delay/cancel rates.
2. `national_rankings.json` — Marketing vs. Operating carrier overall rates + monthly trend series
   with structural-break markers.
3. `routes/<ORIGIN>.json` — Chunked by origin airport: per `(dest, carrier, season/month, time_window)`
   aggregates (`n`, `low_sample`, `delay_15_rate`, `severe_3hr_rate`, `cancel_rate`, `p50/p90/p95`
   arrival delay, 5-cause share breakdown), plus `operating_carriers`, a weekday × departure
   window `heatmap` per route and a weekday × hour `origin_heatmap` per airport (both all-month
   aggregates; weekday × hour per route would leave 55% of cells under 30 flights).
4. `domino_chains.json` — Hourly departure late-aircraft propagation curve + curated real anonymized
   single-aircraft day chains (`Tail_Number` sorted chronologically per flight date).
5. `padding_trends.json` — `CRSElapsedTime` vs. `ActualElapsedTime` distributions and 2025-vs-2026
   schedule-shift stats on high-volume routes.
6. `model_eval.json` — Phase 2 model scores, ablation, calibration, slices and the logistic
   `risk_breakdown` that the site can evaluate in the browser.

## Export Rules (Phase 1, `scripts/build_exports.py` → gitignored `data/exports/`)
- **Build:** the database is opened read-only. Nothing is written unless every reconciliation check
  passes, and the output folder is swapped as a whole so no stale files remain. An existing
  `model_eval.json` (written by `scripts/train_models.py`) is carried over.
- **Rates:** `delay_15_rate` and percentiles use completed flights (not cancelled or diverted).
  `severe_3hr_cancel_rate` leaves out diverted flights. `cancel_rate` uses all flights. DOT counts
  cancelled and diverted flights as not on time, so its figures differ.
- **Windows:** year-over-year and padding tables compare January–October 2025 with January–October
  2026 only. Any gap that uses all of 2025 must be labeled `2025 (12 mo)` vs `2026 (Jan–Oct)`.
- **Alaska + Hawaiian:** one `AS+HA` group everywhere except the national `monthly` table; never
  competitors of each other.
- **Matched gap:** own late rate minus competitors' in shared route × month × departure-window
  cells, weighted by own completed flights; unranked below 20% coverage. Never add it to a national
  rate: they describe different flights. Use a 0-centered gap chart nationally, and a slope chart
  only between real rates.
- **Head-to-head:** each shared cell weighs `LEAST(n_a, n_b)` on both sides. `stable_reversal` needs
  3+ routes, 3,000+ matched flights, and opposite gaps of 0.5+ points overall and in both
  January–October windows. Say "Simpson's paradox" only if the overall loser also wins most shared
  routes; otherwise "rank reversal after matching". `head_to_head_windows` and
  `airport_head_to_head` have one row per labeled window; compare years with the Jan–Oct rows only.
- **Hawaii:** flights between the islands (Southwest is the main competitor) drive part of the
  `AS+HA` gap; `national_rankings.json` metadata gives it with and without them.
- **Aircraft chains:** 4–6 legs flown as planned by one operator, 15+ actual and 20+ scheduled
  ground minutes (a shorter scheduled turn means an aircraft swap), no DST-change or date-line days,
  no tail numbers or exact dates published. On every leg, late-aircraft minutes are at most the
  previous arrival delay (0 if on time or early, and 0 on leg 1): more came from another plane.
  Snowball days end 60+ minutes late and at least double the first delay. Broken-route counts use fully operated aircraft-days only.

## Modeling Rules (Phase 2, `scripts/train_models.py`)
- **Scope and split:** Top 50 origins to any destination; train on 2025, test once on Jan–Oct 2026.
  Settings are chosen on held-out weeks of 2025. Never use 2026 to choose anything.
- **Learned from 2025 only:** encoders, scaling, imputation and the route medians that judge
  `CRSElapsedTime`. Implausible schedules become missing; the flights stay in the test set.
- **Rows:** `is_delay_15` uses completed flights with an arrival record. `is_severe_3hr_or_cancel`
  adds cancelled flights and leaves out diverted ones.
- **Features:** `AS+HA` merged, DOT airport IDs, month, weekday, departure hour, distance, and (boosted
  model only) scheduled minutes. `check_features` rejects any `LEAKAGE_COLUMNS` name or SQL.
- **Risk breakdown:** the logistic model, centered on the average 2025 flight. Unlisted categories
  contribute 0.0. Label it as separate from the boosted model, and as association, not cause.
- **Airline vs. schedule:** quote the airline's gain both alone and added last, never one number.

## Hosting Rules (Phase 3B, see `docs/deploy.md`)
- **Static first:** Cloudflare Pages by direct upload. Everything must work without the AI helper.
- **Builds:** `npm run build` has no trace of the helper; `npm run build:deploy` (`VITE_AI_HELPER=1`)
  includes it. `check-deploy.mjs` must pass before any upload. Deploy only when the user asks.
- **Caching:** `/assets/` and `/data/` are cached for a year, so every data request needs `?v=<hash>`;
  only `data/site.json` is rechecked. `404.html` belongs in those two folders, never at the top
  level, where it would switch off the fallback to `index.html`. There is no `_redirects`.
- **AI helper:** `functions/api/parse.ts` returns place words and trip details, never numbers or
  airport codes; our own parser resolves the places and its findings win. No logging. Emails and long
  numbers are refused in `src/query/aiAnswer.ts`, which the browser and the Function share.

## Style & Workflow
- Python `>=3.11`, strict type hints, concise docstrings, `ruff` clean, `pytest` green.
- Small, auditable diffs. Stay in Plan Mode and ask before adding heavy dependencies.
- Never silently swallow network errors or overwrite valid raw files with HTML error pages.
