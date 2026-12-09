# SponsorWatch UK

A plain HTML/CSS/vanilla JavaScript search of the UK Home Office licensed sponsor register, with daily diffs, company histories, CSV downloads and RSS. Unofficial; not legal or immigration advice.

Live: https://alfred-pennyworth-ai.github.io/sponsorwatch-uk/

## Source and licence

The [Home Office publication](https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers) provides the CSV. The [GOV.UK Content API](https://www.gov.uk/api/content/government/publications/register-of-licensed-sponsors-workers) identifies its current attachment and update time; the HTML publication is a fallback. Register fetching needs no API keys or paid services. We use PostHog for anonymous usage analytics; the committed project key is a public browser key. Blocking analytics does not affect search.

Contains public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).

## Run locally

Use Node 22 and Python 3 (the XML test and static server use Python's standard library):

```sh
node scripts/update.mjs
node --test tests/*.test.mjs
node scripts/build.mjs
python3 -m http.server 8000 --directory _site
```

Open http://localhost:8000/. Every local link and asset/data URL is relative, including under the `/sponsorwatch-uk/` Pages path. If no verified data is available, the UI reports unavailable instead of inventing figures.

## Method

CSV parsing handles quotes, BOM and whitespace. Normalized name, town and county form a lowercased SHA-1 key (12 hex digits). Unique rating/route pairs are sorted. Changes compare entities and their pairs; name or location changes can appear as removal/addition. Register absence is not evidence of a particular immigration decision. History starts at the first successful snapshot; baseline events are not stored for each company.

The snapshot is compact JSON with one entity per line for small daily git deltas. Search shards encode rating/route pairs through lookup tables and group names by their first normalized character, chunked at 700 KB. Search matches the start of organisation names, ignoring case and punctuation, and fetches only the relevant buckets with up to four concurrent requests. Filter-only searches need all buckets. All matches are ranked (exact names first, then alphabetically) before the 200-result display limit. Company views load one of 16 key-to-shard lookup files, partitioned by the first hex digit of the company key, and one history bucket. Queries and route/rating filters are shareable in the URL.

## Refresh and generated data

`.github/workflows/deploy.yml` runs at 12:15 UTC daily, on main pushes, and manually. Metadata is compared before CSV fetching. A successful snapshot today skips further downloads, including push runs. An attempt marker prevents repeat CSV attempts that day after failures. HTTP metadata requests retry with capped backoff and Retry-After. Failures warn and retain previous data. New source snapshots produce a day file even when no entities changed; unchanged metadata produces no new day file. RSS covers the last 30 snapshot days and the first 50 events per day.

All `data/search/`, `data/keys/`, `data/history/`, `data/changes/`, `data/snapshot.json`, `data/state.json`, `data/feed.xml` and `data/download-attempt.json` are generated and ignored in the initial code review. The workflow force-adds persistent data and commits it before deploying in the same run. Only public data, HTML and assets enter `_site/`; the large previous snapshot and attempt marker are not published. No register dataset is seeded in the code commit. A source outage on first deployment leaves an explicitly unavailable site.

Tune shard size in `scripts/lib.mjs`, search render limits and route filters in `assets/app.js`/`index.html`, or schedule in the workflow. The source CSV schema is validated; schema changes require updating the parser rather than silently guessing.

## Deployments

The source repository deploys the [preview](https://alfred-pennyworth-ai.github.io/sponsorwatch-uk/), with a feedback button that opens a prefilled GitHub issue draft. Preview pages are noindex and canonical to [production](https://alfred-pennyworth-ai.github.io/sponsorwatch-uk-prod/). Production has no feedback assets and uses self-canonical URLs; the 404 page is always noindex without a canonical.

Every existing daily refresh, main push, or manual workflow run builds both outputs after validation. The preview deploys through Pages; `publish-prod` then synchronizes the production artifact into `site/` in `alfred-pennyworth-ai/sponsorwatch-uk-prod`, preserving its README and installing `deploy/prod-pages.yml` as its Pages workflow. Configure the source repository secret `PROD_DEPLOY_KEY` with a write-enabled deploy key for the production repository. Publishing commits only changed files and never force-pushes.

Actions variables `SITE_URL` and `PROD_SITE_URL` configure the preview and production URLs. Local builds accept `DEPLOY_ENV=preview|prod` (default preview), `FEEDBACK=1|0` (default on for preview, off for prod), `SITE_URL`, and `PROD_URL`. URLs must be HTTP(S), without credentials, queries or fragments; trailing slashes are normalized. `GITHUB_SHA`, when set, supplies the first 12 characters of build metadata. Analytics retains the site name and records the deployment environment.

```sh
DEPLOY_ENV=preview FEEDBACK=1 SITE_URL=https://alfred-pennyworth-ai.github.io/sponsorwatch-uk/ node scripts/build.mjs _site
DEPLOY_ENV=prod FEEDBACK=0 SITE_URL=https://alfred-pennyworth-ai.github.io/sponsorwatch-uk-prod/ node scripts/build.mjs _prod
```

Build into any output directory with `node scripts/build.mjs <output-directory>` (default `_site`). RSS URLs are regenerated for that build's `SITE_URL`; browser assets and navigation remain relative. Build tests use temporary directories. For a production custom domain, set `PROD_SITE_URL`, configure production Pages and DNS, and the builder generates CNAME from the hostname. Preview never receives a CNAME, and source CNAME files are not copied.
