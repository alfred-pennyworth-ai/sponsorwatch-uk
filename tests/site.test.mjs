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
    const built = spawnSync(process.execPath, [script, output], {cwd:dir, encoding:"utf8", env:{...process.env, DEPLOY_ENV:"prod", FEEDBACK:"0", SITE_URL:"https://example.org/"}});
    assert.equal(built.status, 0, built.stderr);
    for (const asset of ["ds.css", "ds.js", "fonts/manrope-latin-wght-normal.woff2", "fonts/OFL-Manrope.txt"])
      assert.ok((await readFile(join(output, "assets", asset))).length > 0, asset);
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

test('shared design assets are local, licensed and linked on every page', async () => {
  const root = new URL('../', import.meta.url);
  const pages = (await readdir(root, { recursive: true })).filter(name => name.endsWith('.html') && !name.startsWith('_site/') && !name.startsWith('node_modules/') && !name.startsWith('.'));
  assert.ok(pages.length > 0);
  for (const name of pages) {
    const html = await readFile(new URL(name, root), 'utf8');
    assert.match(html, /href\s*=\s*["']assets\/ds\.css["']/);
    assert.match(html, /<script\b(?=[^>]*\bsrc=["']assets\/ds\.js["'])(?=[^>]*\sdefer(?:\s|>))[^>]*>/);
    const sharedStyle = html.indexOf('href="assets/ds.css"');
    const siteStyle = html.indexOf('href="assets/style.css"');
    assert.ok(sharedStyle >= 0 && siteStyle > sharedStyle, `${name}: stylesheet order`);
    const header = html.match(/<header\b[^>]*class="ds-header"[^>]*>([\s\S]*?)<\/header>/)?.[1];
    assert.ok(header, `${name}: main header`);
    const nav = header.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(nav, `${name}: main navigation`);
    const links = [...nav.matchAll(/<a\b([^>]*)>/g)].map(match => match[1]);
    const current = links.filter(link => /aria-current="page"/.test(link));
    if (name === '404.html') {
      assert.equal(current.length, 0, '404 has no corresponding main navigation link');
    } else {
      assert.equal(current.length, 1, `${name}: one current navigation link`);
      assert.ok(current[0].includes(`href="${name}"`), `${name}: current page link`);
    }
    assert.match(html, /<link\s+rel="preload"\s+href="assets\/fonts\/manrope-latin-wght-normal\.woff2"\s+as="font"\s+type="font\/woff2"\s+crossorigin/);
    assert.match(html, /assets\/analytics\.js/);
    assert.match(html, /class="ds-skip"/);
  }
  assert.ok((await readFile(new URL('assets/fonts/manrope-latin-wght-normal.woff2', root))).length > 1000);
  assert.match(await readFile(new URL('assets/fonts/OFL-Manrope.txt', root), 'utf8'), /SIL OPEN FONT LICENSE/);
  const css = await readFile(new URL('assets/ds.css', root), 'utf8');
  assert.match(css, /prefers-reduced-motion\s*:\s*reduce/);
  assert.match(css, /@font-face\s*\{[^}]*src\s*:\s*url\(\s*['"]?fonts\/manrope-latin-wght-normal\.woff2['"]?\s*\)/s);
  assert.ok(Buffer.byteLength(css) < 14000);
  assert.ok((await readFile(new URL('assets/ds.js', root))).length < 3000);
  async function inspect(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || ['node_modules', '_site'].includes(entry.name)) continue;
      const file = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
      if (entry.isDirectory()) {
        if (dir.href !== root.href || ['assets', 'scripts', 'tests'].includes(entry.name))
          await inspect(file);
        continue;
      }
      if (!/\.(html|css|js|mjs|md)$/.test(entry.name)) continue;
      const source = await readFile(file, 'utf8');
      for (const forbidden of ['ap' + 'yx', 'gp' + 'usd']) assert.ok(!source.toLowerCase().includes(forbidden), `${file}: reference branding`);

    }
  }
  await inspect(root);
});

test('site CSS and application use defined shared design tokens', async () => {
  const css = await readFile('assets/ds.css', 'utf8');
  const defined = new Set([...css.matchAll(/(--ds-[\w-]+)\s*:/g)].map(match => match[1]));
  for (const file of ['assets/style.css', 'assets/app.js']) {
    const source = await readFile(file, 'utf8');
    for (const [, token] of source.matchAll(/var\(\s*(--ds-[\w-]+)/g)) {
      assert.ok(defined.has(token), `${file}: undefined token ${token}`);
    }
  }
});
