function decode(row, index) { return [...row.slice(0, 4), row[4].map(e => [index.ratings[e[0]], index.routes[e[1]]])]; }
const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const fold = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
async function json(path) {
  const r = await fetch(path);
  if (!r.ok) throw Error("Data unavailable");
  return r.json();
}
function el(tag, text, parent) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (tag === "article") node.className = "ds-card ds-card--interactive";
  parent?.append(node);
  return node;
}
function companyLink(row, parent) {
  const a = el("a", row[1], parent);
  a.href = "index.html?company=" + row[0];
  return a;
}
function entries(list, parent) {
  const ul = el("ul", "", parent);
  for (const e of list) el("li", e.join(" — "), ul);
}
async function detail(key, state) {
  const host = $("#results");
  host.replaceChildren();
  const back = el("a", "Back to search", host); back.href = "index.html";
  if (!/^[0-9a-f]{12}$/.test(key)) { el("p", "Invalid company identifier.", host); return; }
  const index = await json("data/search/index.json");
  const shard = (await json(`data/keys/${key[0]}.json`))[key];
  const row =
    shard &&
    (await json(`data/search/${shard}.json`)).find((r) => r[0] === key);
  el("h2", row?.[1] || "Organisation no longer in current register", host);
  if (row) {
    el("p", [row[2], row[3]].filter(Boolean).join(", "), host);
    entries(decode(row, index)[4], host);
  }
  el("h3", "History", host);
  let history = {};
  try {
    history = await json(`data/history/${key.slice(0, 2)}.json`);
  } catch {}
  const events = history[key] || [];
  el(
    "p",
    `Tracking began ${state.baseline_date}. Earlier history is unavailable.`,
    host,
  );
  if (!events.length) el("p", "No changes recorded since the baseline.", host);
  for (const event of [...events].reverse()) {
    el("h4", `${event.date} · ${event.change}`, host);
    el("p", event.details, host);
  }
}
async function searchPage(state) {
  if (params.has("company")) {
    $("#search-form").hidden = true;
    $("#latest").closest("section").hidden = true;
    return detail(params.get("company"), state);
  }
  const dates = await json("data/changes/index.json");
  const latest = dates[0];
  if (latest) {
    $("#latest").textContent = latest.baseline
      ? `${latest.date}: first snapshot; daily comparisons begin with the next update.`
      : `${latest.date}: ${latest.added} added · ${latest.removed} removed · ${latest.changed} changed`;
    $("#latest-csv").href = `data/changes/${latest.date}.csv`;
    $("#latest-csv").hidden = false;
  }
  const index = await json("data/search/index.json");
  for (const [selector, values] of [["#route", index.routes], ["#rating", index.ratings]])
    for (const value of values) el("option", value, $(selector)).value = value;
  const cache = new Map();
  let generation = 0;
  $("#q").value = params.get("q") || "";
  $("#route").value = params.get("route") || "";
  $("#rating").value = params.get("rating") || "";
  async function run() {
    const current = ++generation;
    const q = fold($("#q").value),
      route = $("#route").value,
      rating = $("#rating").value;
    const url = new URL(location.href);
    url.search = "";
    for (const [k, v] of [
      ["q", $("#q").value],
      ["route", route],
      ["rating", rating],
    ])
      if (v) url.searchParams.set(k, v);
    history.replaceState(null, "", url);
    const host = $("#results");
    host.replaceChildren();
    if (q.length < 2 && !route && !rating) {
      $("#count").textContent =
        "Enter at least two letters, or choose a filter.";
      return;
    }
    $("#count").textContent = "Searching register…";
    const bucket = /^[a-z]$/.test(q[0] || "") ? q[0] : "other";
    const names = q ? index.buckets[bucket] || [] : Object.values(index.buckets).flat();
    let cursor = 0;
    await Promise.all(Array.from({length: Math.min(4, names.length)}, async () => {
      while (cursor < names.length && current === generation) {
        const name = names[cursor++];
        if (!cache.has(name)) cache.set(name, await json(`data/search/${name}.json`));
      }
    }));
    if (current !== generation) return;
    let total = 0;
    const matches = [];
    for (const name of names) for (const raw of cache.get(name) || []) {
      if (!fold(raw[1]).startsWith(q)) continue;
      const row = decode(raw, index);
      if (row[4].some(e => (!route || e[1] === route) && (!rating || e[0] === rating))) {
        total++; matches.push(row);
      }
    }
    matches.sort((a, b) => Number(fold(b[1]) === q) - Number(fold(a[1]) === q) || a[1].localeCompare(b[1]));
    $("#count").textContent =
      `${total.toLocaleString()} results${total > 200 ? " · showing the first 200 matches; refine your search" : ""}`;
    for (const row of matches.slice(0, 200)) {
      const card = el("article", "", host);
      companyLink(row, card);
      el("p", [row[2], row[3]].filter(Boolean).join(", "), card);
      entries(row[4], card);
    }
  }
  $("#search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run().catch(unavailable);
  });
  await run();
}
function unavailable() {
  $("#status").textContent =
    "Register data is currently unavailable. Please check the official GOV.UK register.";
}
async function changesPage() {
  const days = await json("data/changes/index.json");
  const host = $("#days");
  for (const d of days) {
    const p = el("p", "", host);
    const a = el(
      "a",
      `${d.date} · ${d.baseline ? "baseline snapshot" : `${d.added} added, ${d.removed} removed, ${d.changed} changed`}`,
      p,
    );
    a.href = "changes.html?date=" + d.date;
  }
  const date = params.get("date") || days[0]?.date;
  if (!days.some((d) => d.date === date)) {
    el("p", "Daily changes unavailable for this date.", $("#daily")); return;
  }
  const day = await json(`data/changes/${date}.json`);
  const result = $("#daily");
  el("h2", date, result);
  const download = el("a", "Download daily CSV", result);
  download.href = `data/changes/${date}.csv`;
  if (day.baseline)
    el("p", "First snapshot: no earlier comparison is available.", result);
  if (!day.baseline && !day.changes.length)
    el("p", "No entity changes in this snapshot.", result);
  for (const c of day.changes) {
    const card = el("article", "", result);
    el("strong", c.change + " · ", card);
    companyLink([c.key, c.name], card);
    el("p", [c.town, c.county].filter(Boolean).join(", "), card);
    el("p", c.details, card);
  }
}
try {
  const state = await json("data/state.json");
  for (const [selector, value] of [
    ["#freshness", state.fetched_at?.replace("T", " ").replace(/(?:\.\d+)?Z$/, " UTC") || "Unavailable"],
    ["#hero-entities", Number.isFinite(state.entity_count) ? state.entity_count.toLocaleString() : "Unavailable"],
    ["#hero-rows", Number.isFinite(state.row_count) ? state.row_count.toLocaleString() : "Unavailable"],
    ["#register-total", Number.isFinite(state.entity_count) ? state.entity_count.toLocaleString() : "Unavailable"],
  ]) {
    const node = $(selector);
    if (node) node.textContent = value;
  }
  $("#status").textContent =
    `${state.entity_count.toLocaleString()} organisations · ${state.row_count.toLocaleString()} route rows · Tracking since ${state.baseline_date}`;
  $("#fetched").textContent =
    `Last fetched: ${state.fetched_at.replace("T", " ").replace(/(?:\.\d+)?Z$/, " UTC")}`;
  if (document.body.dataset.page === "search") await searchPage(state);
  if (document.body.dataset.page === "changes") await changesPage();
} catch {
  unavailable();
}
