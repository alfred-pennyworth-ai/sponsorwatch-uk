import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { entities, diff, csv, rss, shards, sourceUnchanged } from "./lib.mjs";
const publication =
  "https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers";
const today = new Date().toISOString().slice(0, 10);
const read = async (p, f) => {
  try {
    return JSON.parse(await readFile(p, "utf8"));
  } catch {
    return f;
  }
};
async function save(p, v) {
  await mkdir(p.slice(0, p.lastIndexOf("/")), { recursive: true });
  await writeFile(p, typeof v === "string" ? v : JSON.stringify(v) + "\n");
}
async function writeSearch(search) {
  await rm("data/search", { recursive: true, force: true });
  for (const [p, v] of Object.entries(search.files)) await save(`data/search/${p}.json`, v);
  await save("data/search/index.json", search.index);
  await rm("data/keys", { recursive: true, force: true });
  for (const [prefix, keys] of Object.entries(search.keys)) await save(`data/keys/${prefix}.json`, keys);
}
async function fetchPublic(url, retry = true) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, {
      headers: {
        "User-Agent":
          "sponsorwatch-uk-bot (+https://github.com/alfred-pennyworth-ai/sponsorwatch-uk)",
      },
      signal: AbortSignal.timeout(90000),
    });
    if (r.ok) return r;
    if (retry && (r.status === 429 || r.status >= 500) && attempt < 2) {
      const retry = r.headers.get("retry-after");
      const delay = retry
        ? (Number.isFinite(Number(retry)) ? Number(retry) * 1000 : Date.parse(retry) - Date.now())
        : 2000 * 2 ** attempt;
      if (delay > 60000) throw Error("Retry-After exceeds this run wait limit");
      await new Promise((resolve) =>
        setTimeout(resolve, Number.isFinite(delay) ? Math.max(1000, delay) : 2000 * 2 ** attempt),
      );
    } else throw Error("HTTP " + r.status + " " + url);
  }
  throw Error("Fetch retries exhausted");
}
const state = await read("data/state.json", null);
try {
  // Upgrade existing generated search data even when today's CSV must not be downloaded again.
  const existingIndex = await read("data/search/index.json", null);
  if (state && (!existingIndex?.buckets || !existingIndex?.ratings || !existingIndex?.keyBuckets)) {
    const snapshot = await read("data/snapshot.json", null);
    if (!Array.isArray(snapshot)) throw Error("Snapshot unavailable for search migration");
    await writeSearch(shards(snapshot));
  }
  if (state?.fetched_at?.startsWith(today)) {
    console.log("Snapshot already fetched today; no download.");
    process.exit(0);
  }
  let source,
    updated = null;
  try {
    const meta = await (
      await fetchPublic(
        "https://www.gov.uk/api/content/government/publications/register-of-licensed-sponsors-workers",
      )
    ).json();
    source = meta.details.attachments.find(
      (a) => a.content_type === "text/csv",
    )?.url;
    updated = meta.public_updated_at;
    if (!source) throw Error("No CSV attachment");
  } catch (error) {
    console.warn("Content API unavailable:", error.message);
    const html = await (await fetchPublic(publication)).text();
    source = html.match(
      /href="(https:\/\/assets\.publishing\.service\.gov\.uk\/[^" ]+\.csv)"/i,
    )?.[1];
    if (!source) throw Error("No verified CSV link");
  }
  if (
    sourceUnchanged(state, source, updated)
  ) {
    console.log("Source unchanged; no CSV download.");
    process.exit(0);
  }
  // Persist the attempt before downloading: even failed runs must not fetch the CSV twice in one day.
  const attempt = await read("data/download-attempt.json", {});
  if (attempt.date === today) {
    console.warn(
      "CSV download already attempted today; preserving existing data.",
    );
    process.exit(0);
  }
  await save("data/download-attempt.json", { date: today });
  await new Promise((r) => setTimeout(r, 1000));
  const body = await (await fetchPublic(source, false)).text();
  const parsed = entities(body);
  if (!parsed.entities.length) throw Error("Empty register");
  const previous = await read("data/snapshot.json", null);
  if (state && !Array.isArray(previous))
    throw Error("Previous snapshot unavailable; refusing to invent changes");
  const baseline = state?.baseline_date || today;
  const changes = state ? diff(previous, parsed.entities, today) : [];
  const summary = {
    date: today,
    added: changes.filter((c) => c.change === "added").length,
    removed: changes.filter((c) => c.change === "removed").length,
    changed: changes.filter((c) => c.change === "changed").length,
    baseline: !state,
  };
  const index = await read("data/changes/index.json", []);
  const days = [summary, ...index.filter((d) => d.date !== today)].sort(
    (a, b) => b.date.localeCompare(a.date),
  );
  const history = {};
  for (const c of changes) {
    const prefix = c.key.slice(0, 2);
    history[prefix] ??= await read(`data/history/${prefix}.json`, {});
    (history[prefix][c.key] ??= []).push({
      date: today,
      change: c.change,
      details: c.details,
    });
  }
  const search = shards(parsed.entities);
  // Derive and validate everything before mutating the published dataset.
  const feed = [];
  for (const d of days.slice(0, 30))
    feed.push(d.date === today ? { ...summary, changes } : { ...d, ...(await read(`data/changes/${d.date}.json`, {})) });
  const feedXML = rss(feed);
  for (const [p, v] of Object.entries(history)) await save(`data/history/${p}.json`, v);
  await writeSearch(search);
  await save(`data/changes/${today}.json`, { ...summary, changes });
  await save(
    `data/changes/${today}.csv`,
    csv([
      ["date", "change", "organisation", "town", "county", "details"],
      ...changes.map((c) => [
        today,
        c.change,
        c.name,
        c.town,
        c.county,
        c.details,
      ]),
    ]),
  );
  await save("data/changes/index.json", days);
  await save("data/feed.xml", feedXML);
  await save(
    "data/snapshot.json",
    "[\n" + parsed.entities.map((e) => JSON.stringify(e)).join(",\n") + "\n]\n",
  );
  await save("data/state.json", {
    source_url: source,
    source_public_updated_at: updated,
    fetched_at: new Date().toISOString(),
    baseline_date: baseline,
    entity_count: parsed.entities.length,
    row_count: parsed.rows,
    sha256: createHash("sha256").update(body).digest("hex"),
  });
  console.log(
    JSON.stringify({
      ...summary,
      entity_count: parsed.entities.length,
      row_count: parsed.rows,
      source,
    }),
  );
} catch (error) {
  console.warn("Source unavailable; previous data retained:", error.message);
}
