import { siteURL } from "./config.mjs";
import { createHash } from "node:crypto";
export const normalize = (s) =>
  s
    .replace(/^\uFEFF/, "")
    .trim()
    .replace(/\s+/g, " ");
export function parseCSV(text) {
  const rows = [];
  let row = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (quoted) throw Error("Unclosed CSV quote");
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
export function entities(text) {
  const rows = parseCSV(text);
  const header = (rows.shift() || []).map(normalize);
  if (
    header.join(",") !==
    "Organisation Name,Town/City,County,Type & Rating,Route"
  )
    throw Error("Unexpected CSV header");
  const map = new Map();
  for (const row of rows) {
    if (row.length !== 5) throw Error("Unexpected CSV row");
    const [name, town, county, type, route] = row.map(normalize);
    if (!name) continue;
    const key = createHash("sha1")
      .update([name, town, county].map((v) => v.toLowerCase()).join("|"))
      .digest("hex")
      .slice(0, 12);
    const e = map.get(key) || { key, name, town, county, entries: [] };
    if (!e.entries.some((v) => v[0] === type && v[1] === route))
      e.entries.push([type, route]);
    map.set(key, e);
  }
  return {
    rows: rows.length,
    entities: [...map.values()]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((e) => ({
        ...e,
        entries: e.entries.sort((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
        ),
      })),
  };
}
export function diff(before, after, date) {
  const old = new Map(before.map((e) => [e.key, e])),
    next = new Map(after.map((e) => [e.key, e]));
  const result = [];
  for (const e of after) {
    const p = old.get(e.key);
    if (!p)
      result.push({
        ...e,
        date,
        change: "added",
        details: "Added to register",
      });
    else if (JSON.stringify(p.entries) !== JSON.stringify(e.entries)) {
      const removed = p.entries.filter(
          (v) =>
            !e.entries.some((w) => JSON.stringify(w) === JSON.stringify(v)),
        ),
        added = e.entries.filter(
          (v) =>
            !p.entries.some((w) => JSON.stringify(w) === JSON.stringify(v)),
        );
      result.push({
        ...e,
        date,
        change: "changed",
        details: [
          ...removed.map((v) => "Removed: " + v.join(" — ")),
          ...added.map((v) => "Added: " + v.join(" — ")),
        ].join("; "),
      });
    }
  }
  for (const e of before)
    if (!next.has(e.key))
      result.push({
        ...e,
        date,
        change: "removed",
        details: "Removed from register",
      });
  return result.sort((a, b) => a.key.localeCompare(b.key));
}
export const xml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
export const csv = (rows) =>
  rows
    .map((r) =>
      r.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(","),
    )
    .join("\n") + "\n";
export function rss(days, base = siteURL()) {
  base = base.replace(/\/?$/, "/");
  return (
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>SponsorWatch UK</title><link>${xml(base)}</link><description>Home Office sponsor register changes</description>` +
    days
      .slice(0, 30)
      .map(
        (d) =>
          `<item><title>${xml(d.date + ": " + (d.baseline ? "Baseline snapshot" : d.added + " added, " + d.removed + " removed, " + d.changed + " changed"))}</title><link>${xml(base)}changes.html?date=${d.date}</link><guid>${xml(base)}changes.html?date=${d.date}</guid><pubDate>${new Date(d.date + "T12:00:00Z").toUTCString()}</pubDate><description>${xml(
            (d.baseline ? [{ change: "Baseline snapshot", name: "Tracking begins", details: "Earlier history unavailable" }] : d.changes || [])
              .slice(0, 50)
              .map((c) => c.change + ": " + c.name + " — " + c.details)
              .join("\n"),
          )}</description></item>`,
      )
      .join("") +
    "</channel></rss>"
  );
}
export const fold = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export function shards(list, maxBytes = 700000) {
  const ratings = [...new Set(list.flatMap(e => e.entries.map(v => v[0])))].sort();
  const routes = [...new Set(list.flatMap(e => e.entries.map(v => v[1])))].sort();
  const groups = {};
  for (const e of list) {
    const first = fold(e.name)[0] || "_";
    const bucket = /^[a-z]$/.test(first) ? first : "other";
    (groups[bucket] ??= []).push([e.key, e.name, e.town, e.county, e.entries.map(v => [ratings.indexOf(v[0]), routes.indexOf(v[1])])]);
  }
  const files = {}, buckets = {}, keys = Object.fromEntries(
    [..."0123456789abcdef"].map(prefix => [prefix, {}]),
  );
  for (const [bucket, rows] of Object.entries(groups)) {
    let part = [], size = 2, n = 0;
    function flush() {
      if (!part.length) return;
      const name = bucket + n++;
      files[name] = part;
      (buckets[bucket] ??= []).push(name);
      for (const row of part) keys[row[0][0]][row[0]] = name;
      part = []; size = 2;
    }
    for (const row of rows) {
      const bytes = Buffer.byteLength(JSON.stringify(row)) + 1;
      if (bytes + 2 > maxBytes) throw Error("Oversize entity");
      if (size + bytes > maxBytes) flush();
      part.push(row); size += bytes;
    }
    flush();
  }
  return { files, keys, index: { buckets, ratings, routes, keyBuckets: true } };
}
export function sourceUnchanged(state, source, updated) {
  return state?.source_url === source && (updated == null || state.source_public_updated_at === updated);
}
