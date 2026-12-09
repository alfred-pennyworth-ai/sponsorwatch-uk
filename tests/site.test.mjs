import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat, mkdtemp, mkdir, writeFile, rm, cp } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { entities, diff, rss, shards, parseCSV, csv, sourceUnchanged } from "../scripts/lib.mjs";
const fixture = async (name) =>
  entities(
    await readFile(new URL(`fixtures/${name}.csv`, import.meta.url), "utf8"),
  ).entities;
test("added, removed, rating and route changes", async () => {
  const changes = diff(
    await fixture("before"),
    await fixture("after"),
    "2026-12-08",
  );
  assert.equal(changes.length, 4);
  assert.equal(changes.find((c) => c.name === "Gamma").change, "added");
  assert.equal(changes.find((c) => c.name === "Beta").change, "removed");
  assert.match(
    changes.find((c) => c.name === "Alpha").details,
    /Removed: Worker \(A rating\).*Added: Worker \(B rating\)/,
  );
  assert.match(
    changes.find((c) => c.name === "Delta").details,
    /Added: Temporary Worker/,
  );
  assert.deepEqual(
    diff(await fixture("before"), await fixture("before"), "2026-12-08"),
    [],
  );
});
test("BOM, spaces, quoted commas, duplicate rows, stable keys", () => {
  const text =
    '\uFEFFOrganisation Name,Town/City,County,Type & Rating,Route\r\n"  A,   B ", London ,, Worker (A rating) , Skilled Worker  \r\n"A, B",London,,Worker (A rating),Skilled Worker\r\n';
  const result = entities(text);
  assert.equal(result.rows, 2);
  assert.equal(result.entities.length, 1);
  assert.equal(result.entities[0].name, "A, B");
  assert.equal(result.entities[0].entries.length, 1);
  assert.equal(
    result.entities[0].key,
    entities(
      text
        .toLowerCase()
        .replace(
          "organisation name,town/city,county,type & rating,route",
          "Organisation Name,Town/City,County,Type & Rating,Route",
        ),
    ).entities[0].key,
  );
  assert.throws(() => parseCSV('"bad'));
});
test("CSV quotes roundtrip", () =>
  assert.deepEqual(parseCSV(csv([["a,b", '"hello"', "line\nbreak"]])), [
    ["a,b", '"hello"', "line\nbreak"],
  ]));
test("RSS is well formed and escapes source text", () => {
  const feed = rss([
    {
      date: "2026-12-08",
      added: 1,
      removed: 0,
      changed: 0,
      changes: [{ change: "added", name: "A & <B>", details: '"route"' }],
    },
  ]);
  assert.match(feed, /A &amp; &lt;B&gt;/);
  assert.match(rss([{date:"2026-12-08", baseline:true}], "https://example.org/"), /Baseline snapshot/);
  assert.match(rss([{date:"2026-12-08", baseline:true}], "https://example.org"), /<link>https:\/\/example.org\/changes.html/);
  const parsed = spawnSync(
    "python3",
    [
      "-c",
      'import sys,xml.etree.ElementTree as E; r=E.fromstring(sys.stdin.read()); assert r.tag=="rss"; assert len(r.findall("channel/item"))==1',
    ],
    { input: feed, encoding: "utf8" },
  );
  assert.equal(parsed.status, 0, parsed.stderr);
  assert.equal(
    (
      rss(
        Array.from({ length: 40 }, () => ({
          date: "2026-12-08",
          added: 0,
          removed: 0,
          changed: 0,
        })),
      ).match(/<item>/g) || []
    ).length,
    30,
  );
});
test("adaptive shards remain bounded and retain all records", async () => {
  const list = await fixture("before");
  const groups = shards(list, 250).files;
  assert.equal(Object.values(groups).flat().length, list.length);
  for (const rows of Object.values(groups))
    assert.ok(Buffer.byteLength(JSON.stringify(rows)) <= 250);
  try {
    for (const dir of ["data/search", "data/keys"])
      for (const file of await readdir(dir))
        assert.ok((await stat(dir + "/" + file)).size < 1000000);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
});
test("all page asset and local navigation URLs are relative", async () => {
  for (const page of ["index.html", "changes.html", "about.html", "404.html"]) {
    const html = await readFile(page, "utf8");
    for (const [, url] of html.matchAll(/(?:href|src)="([^"]+)"/g))
      assert.ok(!url.startsWith("/"), `${page}: ${url}`);
    assert.ok(html.indexOf('<meta charset="utf-8" />') < html.indexOf('<script src="assets/analytics.js">'));
    if (page === "404.html") assert.match(html, /<head>\s*<base href="%%SITE_URL%%" \/>/);
    assert.match(html, /application\/rss\+xml/);
    assert.match(html.replace(/\s+/g, " "), /not legal or immigration advice/);
    assert.match(html, /Open Government Licence/);
  }
  const js = await readFile("assets/app.js", "utf8");
  assert.doesNotMatch(js, /(?:fetch|json)\(['"`]\//);
});

test("schema errors and blank organisations", () => {
  assert.throws(() => entities(""), /header/);
  assert.throws(() => entities("wrong,header"), /header/);
  const header = "Organisation Name,Town/City,County,Type & Rating,Route\n";
  assert.throws(() => entities(header + "a,b,c"), /row/);
  assert.equal(entities(header + ",London,,Worker,Route").entities.length, 0);
});
test("route removal is recorded", async () => {
  const changes = diff(await fixture("after"), await fixture("before"), "2026-12-09");
  assert.match(changes.find(c => c.name === "Delta").details, /Removed: Temporary Worker/);
});
test("unchanged metadata including HTML fallback", () => {
  const state = { source_url: "https://source/file.csv", source_public_updated_at: "timestamp" };
  assert.ok(sourceUnchanged(state, state.source_url, null));
  assert.ok(sourceUnchanged(state, state.source_url, "timestamp"));
  assert.ok(!sourceUnchanged(state, state.source_url, "new"));
  assert.ok(!sourceUnchanged(state, "different", null));
});
test("encoded search roundtrip and bounded shards", async () => {
  const list = await fixture("before");
  const {files, index, keys} = shards(list);
  const decoded = Object.values(files).flat().map(r => ({ key:r[0], name:r[1], town:r[2], county:r[3], entries:r[4].map(e => [index.ratings[e[0]], index.routes[e[1]]]) }));
  assert.deepEqual(decoded.sort((a,b) => a.key.localeCompare(b.key)), list);
  for (const e of list) assert.ok(files[keys[e.key[0]][e.key]].some(r => r[0] === e.key));
  assert.throws(() => shards(list, 5), /Oversize/);
});
test("refresh removes stale shards and fallback avoids CSV downloads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sponsorwatch-test-"));
  try {
    await mkdir(dir + "/data/search", {recursive:true});
    await writeFile(dir + "/data/search/stale.json", "[]");
    const body = await readFile(new URL("fixtures/before.csv", import.meta.url), "utf8");
    const mock = dir + "/mock.mjs";
    await writeFile(mock, `globalThis.fetch = async url => new Response(url.includes('/api/content/') ? JSON.stringify({details:{attachments:[{content_type:'text/csv',url:'https://assets.publishing.service.gov.uk/test.csv'}]},public_updated_at:'timestamp'}) : ${JSON.stringify(body)});`);
    const script = fileURLToPath(new URL("../scripts/update.mjs", import.meta.url));
    let result = spawnSync(process.execPath, ["--import", mock, script], {cwd:dir, encoding:"utf8"});
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /Source unavailable/);
    assert.ok(!(await readdir(dir + "/data/search")).includes("stale.json"));
    const state = JSON.parse(await readFile(dir + "/data/state.json", "utf8"));
    state.fetched_at = "2020-01-01";
    await writeFile(dir + "/data/state.json", JSON.stringify(state));
    await writeFile(mock, `globalThis.fetch = async url => { if (url.includes('/api/content/')) throw Error('offline'); if (url.includes('assets.publishing')) throw Error('unexpected CSV download'); return new Response('<a href="https://assets.publishing.service.gov.uk/test.csv">CSV</a>'); };`);
    result = spawnSync(process.execPath, ["--import", mock, script], {cwd:dir, encoding:"utf8"});
    assert.match(result.stdout, /Source unchanged/);
    assert.deepEqual(JSON.parse(await readFile(dir + "/data/state.json", "utf8")), state);
    assert.equal((await readdir(dir + "/data/keys")).length, 16);
    assert.ok(!(await readdir(dir + "/data/search")).includes("keys.json"));
    // Legacy shards must upgrade even when the once-daily guard skips network access.
    state.fetched_at = new Date().toISOString();
    await writeFile(dir + "/data/state.json", JSON.stringify(state));
    await writeFile(dir + "/data/search/index.json", '["old-hash-shard"]');
    await writeFile(dir + "/data/search/stale.json", "[]");
    await writeFile(mock, "globalThis.fetch = async () => { throw Error('no network expected'); };");
    result = spawnSync(process.execPath, ["--import", mock, script], {cwd:dir, encoding:"utf8"});
    assert.match(result.stdout, /already fetched today/);
    assert.ok(JSON.parse(await readFile(dir + "/data/search/index.json", "utf8")).buckets);
    assert.ok(!(await readdir(dir + "/data/search")).includes("stale.json"));
    // Round-2 compact shards also migrate without a network request.
    const compact = JSON.parse(await readFile(dir + "/data/search/index.json", "utf8"));
    delete compact.keyBuckets;
    await writeFile(dir + "/data/search/index.json", JSON.stringify(compact));
    await writeFile(dir + "/data/search/keys.json", "{}");
    result = spawnSync(process.execPath, ["--import", mock, script], {cwd:dir, encoding:"utf8"});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /already fetched today/);
    assert.ok(!(await readdir(dir + "/data/search")).includes("keys.json"));
    const lookup = shards(await fixture("before")).keys;
    for (const prefix of Object.keys(lookup))
      assert.deepEqual(JSON.parse(await readFile(`${dir}/data/keys/${prefix}.json`, "utf8")), lookup[prefix]);
  } finally { await rm(dir, {recursive:true, force:true}); }
});
test("public output has relative local URLs and configured absolute metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sponsorwatch-build-"));
  try {
    for (const file of ["index.html", "changes.html", "about.html", "404.html", "assets"])
      await cp(file, join(dir, file), {recursive:true});
    await mkdir(join(dir, "data/changes"), {recursive:true});
    await mkdir(join(dir, "data/keys"), {recursive:true});
    await writeFile(join(dir, "data/keys/a.json"), '{"abcdef123456":"a0"}');
    await writeFile(join(dir, "data/changes/index.json"), JSON.stringify([{date:"2026-12-08", baseline:true}]));
    // Summary fields live in the index, as supported by the update script.
    await writeFile(join(dir, "data/changes/2026-12-08.json"), '{"changes":[]}');
    await writeFile(join(dir, "data/feed.xml"), "stale feed");
    const output = join(dir, "public");
    const script = fileURLToPath(new URL("../scripts/build.mjs", import.meta.url));
    const built = spawnSync(process.execPath, [script, output], {cwd:dir, encoding:"utf8", env:{...process.env, SITE_URL:"https://example.org/"}});
    assert.equal(built.status, 0, built.stderr);
    const feed = await readFile(join(output, "data/feed.xml"), "utf8");
    assert.match(feed, /<link>https:\/\/example.org\/changes.html\?date=2026-12-08<\/link>/);
    assert.match(feed, /<guid>https:\/\/example.org\/changes.html\?date=2026-12-08<\/guid>/);
    assert.match(feed, /Baseline snapshot/);
    assert.equal(await readFile(join(output, "data/keys/a.json"), "utf8"), '{"abcdef123456":"a0"}');
    assert.match(await readFile(join(output, "404.html"), "utf8"), /<head>\s*<base href="https:\/\/example.org\/" \/>/);
    async function walk(dir) {
      for (const item of await readdir(dir, {withFileTypes:true})) {
        const path = dir + "/" + item.name;
        if (item.isDirectory()) { await walk(path); continue; }
        if (!/\.(html|js|css|json|xml)$/.test(path)) continue;
        const text = await readFile(path, "utf8");
        assert.doesNotMatch(text, /alfred-pennyworth-ai\.github\.io|%%SITE_URL%%/, path);
        assert.doesNotMatch(text, /(?:href|src)\s*=\s*["']\//, path);
        if (path.endsWith(".html")) {
          assert.match(text, /<head>[\s\S]*src="assets\/analytics.js"[\s\S]*<\/head>/);
          assert.match(text, /https:\/\/example.org\//);
        }
      }
    }
    await walk(output);
  } finally { await rm(dir, {recursive:true, force:true}); }
});
