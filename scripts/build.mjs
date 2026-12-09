import { siteURL } from "./config.mjs";
import { rss } from "./lib.mjs";
import { mkdir, readFile, writeFile, cp, rm } from "node:fs/promises";
const base = siteURL();
const output = process.argv[2] || "_site";
await rm(output, { recursive: true, force: true });
await mkdir(`${output}/data`, { recursive: true });
for (const file of ["index.html", "changes.html", "about.html", "404.html"])
  await writeFile(`${output}/${file}`, (await readFile(file, "utf8")).replaceAll("%%SITE_URL%%", base));
await cp("assets", `${output}/assets`, { recursive: true });
// Only public data is deployed; the diff snapshot and attempt marker stay out of the artifact.
for (const file of ["search", "keys", "history", "changes", "feed.xml", "state.json"]) {
  try {
    await cp(`data/${file}`, `${output}/data/${file}`, { recursive: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

// Rebuild feed absolute URLs even when source metadata has not changed.
try {
  const days = JSON.parse(await readFile("data/changes/index.json", "utf8"));
  const feed = await Promise.all(days.slice(0, 30).map(async d => ({ ...d, ...JSON.parse(await readFile(`data/changes/${d.date}.json`, "utf8")) })));
  await writeFile(`${output}/data/feed.xml`, rss(feed, base));
} catch (error) { if (error.code !== "ENOENT") throw error; }
try { await cp("CNAME", `${output}/CNAME`); } catch (error) { if (error.code !== "ENOENT") throw error; }
