import { join } from "node:path";
import { rss } from "./lib.mjs";
import { mkdir, readFile, writeFile, cp, rm } from "node:fs/promises";
const deployEnv = process.env.DEPLOY_ENV || "preview";
if (!["preview", "prod"].includes(deployEnv)) throw Error("Invalid DEPLOY_ENV");
const feedback = process.env.FEEDBACK ?? (deployEnv === "preview" ? "1" : "0");
if (!["0", "1"].includes(feedback)) throw Error("Invalid FEEDBACK");
function validatedURL(value) {
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || /["<>]/.test(value) || url.search || url.hash || url.username || url.password) throw Error("Invalid deployment URL");
  return url.href.replace(/\/?$/, "/");
}
const base = validatedURL(process.env.SITE_URL || "https://alfred-pennyworth-ai.github.io/sponsorwatch-uk/");
const prodURL = validatedURL(process.env.PROD_URL || "https://alfred-pennyworth-ai.github.io/sponsorwatch-uk-prod/");

const output = process.argv[2] || "_site";
await rm(output, { recursive: true, force: true });
await mkdir(`${output}/data`, { recursive: true });
for (const file of ["index.html", "changes.html", "about.html", "404.html"])
  await writeFile(`${output}/${file}`, await readFile(file, "utf8"));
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

for (const file of ["index.html", "changes.html", "about.html", "404.html"]) {
  const html = await readFile(join(output, file), "utf8");
  const head = [];
  if (deployEnv === "preview" || file === "404.html") head.push('<meta name="robots" content="noindex" />');
  if (file !== "404.html") head.push(`<link rel="canonical" href="${deployEnv === "prod" ? base : prodURL}${file === "index.html" ? "" : file}" />`);
  if (process.env.GITHUB_SHA) head.push(`<meta name="build-commit" content="${process.env.GITHUB_SHA.slice(0, 12).replace(/[^a-zA-Z0-9]/g, "")}" />`);
  if (feedback === "1") head.push('<link rel="stylesheet" href="assets/feedback.css" />', '<script src="assets/feedback.js" data-repo="alfred-pennyworth-ai/sponsorwatch-uk" defer></script>');
  if (!/<meta name="viewport"[^>]*>/.test(html)) throw Error(`Missing viewport anchor in ${file}`);
  await writeFile(join(output, file), html.replaceAll("%%SITE_URL%%", () => base).replace(/(<meta name="viewport"[^>]*>)/, (_, anchor) => `${anchor}\n    ${head.join("\n    ")}`));
}
const analyticsPath = join(output, "assets/analytics.js");
await writeFile(analyticsPath, (await readFile(analyticsPath, "utf8")).replaceAll("%%DEPLOY_ENV%%", deployEnv));
if (feedback === "0") for (const file of ["feedback.js", "feedback.css"]) await rm(join(output, "assets", file), {force: true});
const host = new URL(base).hostname;
if (deployEnv === "prod" && !host.endsWith(".github.io")) await writeFile(join(output, "CNAME"), `${host}\n`);
