import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
const app = await readFile("assets/app.js", "utf8");
class Element {
  constructor() { this.children = []; this.value = ""; this.textContent = ""; }
  append(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  closest() { return this.section ??= new Element(); }
  addEventListener() {}
}
async function page(query, data, type = "search") {
  const nodes = new Map();
  const requests = [];
  let active = 0, peak = 0;
  const document = {
    body: { dataset: {page:type} },
    querySelector: key => { if (!nodes.has(key)) nodes.set(key, new Element()); return nodes.get(key); },
    createElement: () => new Element(),
  };
  await vm.runInNewContext(`(async () => { ${app} })()`, {
    document, URL, URLSearchParams,
    location: {search:query, href:"https://example.org/index.html" + query},
    history:{replaceState() {}},
    fetch: async path => {
      requests.push(path); peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 1)); active--;
      return {ok:Object.hasOwn(data,path), json:async () => data[path]};
    },
  });
  return { nodes, requests, peak };
}
const state = {entity_count:1000, row_count:1100, baseline_date:"2026-12-08", fetched_at:"2026-12-08T12:00:00Z"};
const index = {buckets:{a:["a0","a1","a2","a3","a4"],b:["b0"]}, ratings:["Worker (A (Premium))"], routes:["Skilled Worker"]};
const common = {"data/state.json":state, "data/search/index.json":index, "data/changes/index.json":[]};
test("search routes requests, limits concurrency, and ranks exact matches before capping", async () => {
  const data = {...common};
  for (let i=0;i<5;i++) data[`data/search/a${i}.json`] = Array.from({length:60}, (_,j) => [`${i}${j}`,`Acme ${i} ${j}`,"London","",[[0,0]]]);
  data["data/search/a4.json"].push(["exact", "Acme", "London", "", [[0,0]]]);
  const {nodes, requests, peak} = await page("?q=acme&rating=Worker%20(A%20(Premium))", data);
  assert.match(nodes.get("#count").textContent, /301 results/);
  assert.equal(nodes.get("#hero-entities").textContent, "1,000");
  assert.equal(nodes.get("#hero-rows").textContent, "1,100");
  assert.equal(nodes.get("#register-total").textContent, "1,000");
  assert.equal(nodes.get("#freshness").textContent, "2026-12-08 12:00:00 UTC");
  const cards = nodes.get("#results").children;
  assert.equal(cards.length, 200);
  assert.equal(cards[0].children[0].textContent, "Acme");
  assert.ok(!requests.includes("data/search/b0.json"));
  assert.ok(peak <= 4 && peak > 1);
  assert.equal(cards[0].children[2].children[0].textContent, "Worker (A (Premium)) — Skilled Worker");
});
test("invalid company keys never fetch history and detail hides daily fallback", async () => {
  const {nodes, requests} = await page("?company=../../bad", common);
  assert.ok(nodes.get("#latest").section.hidden);
  assert.equal(nodes.get("#results").children[0].textContent, "Back to search");
  assert.ok(!requests.some(path => path.includes("history")));
});
test("missing day reports unavailable", async () => {
  const {nodes} = await page("?date=missing", common, "changes");
  assert.match(nodes.get("#daily").children[0].textContent, /unavailable/);
});
test("blocked analytics is isolated", async () => {
  const script = await readFile("assets/analytics.js", "utf8");
  let attempted = false;
  const ctx = { document: { createElement() { attempted = true; throw Error("blocked"); } } };
  ctx.window = ctx;
  assert.doesNotThrow(() => vm.runInNewContext(script, ctx));
  assert.ok(attempted, "analytics attempted script injection");
});

test("company detail loads only its key prefix lookup", async () => {
  const key = "abcdef123456";
  const {nodes, requests} = await page(`?company=${key}`, {
    ...common,
    "data/keys/a.json": {[key]:"a0"},
    "data/search/a0.json": [[key,"Acme","London","",[[0,0]]]],
    "data/history/ab.json": {},
  });
  assert.equal(nodes.get("#results").children[1].textContent, "Acme");
  assert.deepEqual(requests.filter(path => path.includes("keys")), ["data/keys/a.json"]);
});

for (const fetched_at of ["2026-12-08T12:34:56Z", "2026-12-08T12:34:56.789Z"]) {
  test(`freshness formats ISO timestamp ${fetched_at} as UTC`, async () => {
    const {nodes} = await page("", {...common, "data/state.json": {...state, fetched_at}});
    assert.equal(nodes.get("#freshness").textContent, "2026-12-08 12:34:56 UTC");
    assert.match(nodes.get("#fetched").textContent, /Last fetched: 2026-12-08 12:34:56 UTC/);
  });
}
