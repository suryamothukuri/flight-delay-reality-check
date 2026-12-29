# Flight-Delay Reality Check

**Is the airline actually to blame for your delay, or is it the route, the time of day, the hub or the weather?**

This project answers that with all 14,281,621 U.S. domestic flights that airlines reported to the Department of
Transportation for January 2025 to October 2026. It cleans the data, compares airlines only where they really compete,
tests how much the airline adds to a delay forecast, and shows the result on a static website that costs nothing to host.

**Live site:** <https://flight-delay-reality-check.pages.dev>

![The home page: delay rates and reported causes for all flights, above a map of the 50 busiest airports](docs/site.png)

## What the data says

**1. The average can point at the wrong airline.** Delta is late less often than United overall: 19.2% of flights arrive
15 or more minutes late, against 21.7%. On the flights where the two compete (same route, month and part of the day)
it flips: United 20.2%, Delta 23.2%. United is the better one on 118 of their 162 shared routes. This is Simpson's
paradox, and it holds for January to October of both 2025 and 2026.

**2. When you fly matters more than who you fly.** For flights leaving between 6 and 7 AM, 10.0% are late. For 7 to
8 PM it is 32.5%. In the forecast models, the airline accounts for only 4–7% of the skill at predicting ordinary
delays, whether it is used alone or added last.

**3. Late aircraft do more damage than any other cause.** Airlines blame themselves for 32.0% of delay minutes. A
plane arriving late from its previous flight accounts for 40.6%, the air traffic system for 21.0% and extreme weather
for 6.2%.

## How it works

```mermaid
flowchart LR
    bts["DOT BTS on-time data<br/>22 monthly files"] --> db[("DuckDB<br/>cleaned flights")]
    air["OurAirports<br/>names and positions"] --> db
    db --> exp["55 JSON files<br/>checked before writing"]
    db --> ml["scikit-learn<br/>train 2025, test 2026"]
    ml --> exp
    exp --> site["React site<br/>on Cloudflare Pages"]
    site -. "only if a question<br/>cannot be read" .-> ai["Optional AI helper<br/>on Workers AI"]
```

| Part | Where | What it does |
|---|---|---|
| Data | [`scripts/download_data.py`](scripts/download_data.py), [`src/flight_check/`](src/flight_check) | Downloads, checks, cleans and loads the files into DuckDB |
| Exports | [`scripts/build_exports.py`](scripts/build_exports.py) | Writes the site's JSON, and only if every total reconciles |
| Models | [`scripts/train_models.py`](scripts/train_models.py) | Trains and tests the booking-time delay models |
| Site | [`web/`](web) | React, TypeScript, ECharts and visx. A first visit downloads about 315 KB |

The site has no server or database. The search box uses a fixed set of rules, and the risk model runs in your browser.
The AI helper is off by default. When on, it only suggests which places, day, time and airline a question means. It
never supplies a number.

### Fair comparisons

Airlines fly different routes at different times, so their averages are not comparable. Each airline is instead compared
with its competitors inside the same route, month and part of the day. Airlines with less than 20% of their flights
on shared routes are not ranked.

### Models

The models use only what you know when you book: airline, route, month, weekday, hour, distance and scheduled time. They learn
from 2025 and are tested once on January to October 2026 (4,876,813 completed flights).

| Boosted trees, tested on 2026 | ROC AUC | Improvement over always guessing the average (Brier skill) |
|---|---|---|
| 15+ minutes late | 0.670 | 6.3% |
| 3+ hours late or canceled | 0.701 | 2.0% |

These scores are modest, and that is a finding too: most of what makes one particular flight late is not known when you book.
Delays, actual times, causes and even the tail number are kept out of the models, because they are recorded later or
give away the result. The site also shows calibration, results by airline and airport, and a simpler model you can take apart.

### Following one aircraft through its day

Seven real days (36 flights) show how one late arrival spreads, or how the schedule absorbs it. They are clear examples, not
typical days. Each follows one plane that flew its whole plan: every turn was scheduled at 20 or more minutes and
took at least 15. The delay blamed on a late aircraft can never exceed how late that aircraft arrived. Tail
numbers and exact dates are not published.

## What to keep in mind

- **Airlines report the causes themselves.** "Extreme weather" covers only the worst conditions. Ordinary bad weather
  is counted under air traffic.
- **Our late rates are lower than DOT's.** They cover completed flights. DOT also counts canceled and diverted
  flights as not on time.
- **Airlines changed during the period.** Hawaiian is filed under Alaska from January 2026, so the two are combined.
  Spirit's last flights are on May 1, 2026.
- **West Palm Beach changed its code** from `PBI` to `DJT` on August 18, 2026. DOT's files use the new code for
  all of August. Airports are matched by DOT's ID, so it stays one airport.
- **Alaska's tail numbers are ambiguous** from January 1 to April 21, 2026. Those 97,252 flights are left out of the
  aircraft timelines only.
- **Small samples are flagged.** Any figure based on fewer than 30 flights is muted on the site.
- **The factors in the risk model are associations,** not proof of cause.

**Refunds:** the 3-hour line follows DOT's rule for a significantly delayed domestic flight.
[14 CFR 260.6](https://www.ecfr.gov/current/title-14/section-260.6) says when a refund is due, and
[14 CFR 260.2](https://www.ecfr.gov/current/title-14/section-260.2) sets the deadlines. This project is not legal advice.

## Run it yourself

You need Python 3.11 or newer, Node 24 and about 1.3 GB of disk space (745 MB of downloads and a 521 MB database).

```bash
# 1. Data, exports and models, from the repository root
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
python scripts/download_data.py
python -m flight_check.ingest
python scripts/build_exports.py
python scripts/train_models.py

# 2. The site
cd web
npm ci
npm run sync-data    # copies the exports into the site
npm run build
npm run preview      # http://localhost:4173
```

The data is not in this repository. The tests do not need it:

```bash
pytest && ruff check .                                 # 359 tests, no network
cd web && npm run typecheck && npm run lint && npm test && npm run build
```

With the data in place, `npm run e2e` runs 273 browser tests in Chrome, including accessibility checks and checks of the
figures on screen against the JSON files. [docs/deploy.md](docs/deploy.md) covers publishing.

## Credits and license

- **Code:** [MIT](LICENSE).
- **Data:** [Bureau of Transportation Statistics](https://www.transtats.bts.gov/) (Marketing Carrier On-Time Performance) and
  [OurAirports](https://ourairports.com/data/), both public domain. This project is not affiliated with or endorsed by DOT.
- **Photos, icon and fonts:** the two photos are CC0, the airplane icon is `flight` from Google's Material Symbols
  (Apache License 2.0), and the fonts use the SIL Open Font License. See [web/src/assets/CREDITS.md](web/src/assets/CREDITS.md).
