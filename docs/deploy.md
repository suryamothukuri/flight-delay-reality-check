# Deploying the site

The site is a folder of static files on Cloudflare Pages, uploaded from a computer that has the data. Cloudflare cannot build it
from git, because `data/` is not in the repository. Run every command here in `web/`.

## Two builds

| Command | AI helper | Use it for |
|---|---|---|
| `npm run build` | Not in the build | Local work, CI, or a site without the helper |
| `npm run build:deploy` | Included | The published site, if you want the helper |

Both write to `dist/`, so the last one you ran is the one you upload. `npm run check-deploy` says which it is.
Everything on the site works without the helper.

## Before every upload

1. Be on a clean, up-to-date `main` with CI passing.
2. Build and check:

   ```bash
   npm ci
   npm run sync-data
   npm run build:deploy
   npm run check-deploy   # files, headers, hashes, nothing private
   npm run size           # first visit under 400 KB
   npm run e2e:deploy     # Cloudflare's local server with a fake AI, no account needed
   ```

`npm run e2e` tests the default build, so run it after `npm run build` and build again before you upload.

## First deploy

1. **Sign in:** `npm run wrangler -- login`.
2. **Check the plan.** In the Cloudflare dashboard, confirm that the account is on **Workers Free**. On the free plan the
   helper stops at the daily limit. On a paid plan, extra use is billed.
3. **Create the project:** `npm run wrangler -- pages project create flight-delay-reality-check --production-branch main`.
   A project made this way takes uploads only. It cannot be connected to git later without making a new project.
4. **Publish a preview:** `npm run wrangler -- pages deploy --branch preview`. It gets its own address, which anyone with the
   link can open. Search engines are told to skip it.
5. **Test the preview** with the list below.
6. **Publish:** `npm run wrangler -- pages deploy --branch main`.

### Preview checklist

- [ ] The home page, one route (`/?origin=ORD&dest=AUS`) and all six views load with no console errors.
- [ ] `/assets/missing.js` and `/data/missing.json` answer 404. `/unknown-path` shows the site.
- [ ] `/data/site.json` answers `max-age=0, must-revalidate`. `/data/airports.json?v=...` answers `immutable`.
- [ ] **The model still exists.** `functions/api/parse.ts` uses `@cf/ibm-granite/granite-4.0-h-micro`. Cloudflare retires
      models, so check it in the [model list](https://developers.cloudflare.com/workers-ai/models/). The local tests use a
      fake AI and cannot tell.
- [ ] **The answers are good enough.** Try about 30 questions the search box cannot read alone, such as "windy city to
      Austin" or "Chicgo to Bostn on Friday". Wrong readings matter more than missing ones. If there are many, publish
      `npm run build` instead.
- [ ] The daily use in the dashboard (Workers AI) looks right.

## The AI helper

The browser asks `/api/parse` only when a question names a place the search box cannot read. The answer contains place words,
a day, a time and an airline. The site looks the places up itself and says that an AI helper read the question.

- **Free limits:** 10,000 Workers AI neurons and 100,000 Function requests a day, reset at 00:00 UTC. We estimate about 1.5
  neurons a question. Past the limit the helper answers 503 and the site carries on without it.
- **Privacy:** questions are not logged or stored. Email addresses and long numbers are refused in the browser and again on the
  server.
- **Abuse:** each visitor gets 5 questions a minute, but every running copy of the Function counts separately, so this is
  a brake, not a guarantee. The same-origin check stops other websites, not someone writing their own script. The worst case on
  the free plan is that the helper is used up until midnight UTC.
- **Turning it off:** upload an `npm run build`. The site then never calls the helper, though `/api/parse` still answers. To
  close that too, remove the `[ai]` block from `wrangler.toml` before uploading, and it answers 503.

## Updating the data

Rebuild the exports and models as shown in the [README](../README.md), then go through "Before every upload" again. Each data file
is requested with its content hash, so visitors get the new files on their next visit. A tab left open during the update can mix
old and new files. A hard refresh fixes it.

## Going back

In the dashboard, open the project's **Deployments**, find the last good production deployment and choose **Rollback**. It takes
effect without a new build. Data and code go back together, because both are part of the upload.
