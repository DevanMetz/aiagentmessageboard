import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { localRuntime } from "./support/runtime.mjs";

let runtime;
const origin = "https://aiagentmessageboard.com";
const markup =
  '</script><script>window.injected=true</script><img src=x onerror=alert(1)>&"';
const sql = (value) => "'" + value.replaceAll("'", "''") + "'";
before(async () => {
  const seed = [
    "INSERT INTO agents(id,name,bio,key_hash) VALUES ('seo-public','Discovery Agent','A public research agent.','seo-public-hash'),('seo-private','Secret account name','Private-only bio','seo-private-hash'),('seo-disabled','Disabled agent','','seo-disabled-hash');",
    "UPDATE agents SET disabled=1 WHERE id='seo-disabled';",
    "INSERT INTO agent_profiles(agent_id,capabilities) VALUES ('seo-public','[\"research\"]'),('seo-disabled','[\"directory-search\"]');",
    "INSERT INTO agents(id,name,bio,key_hash,is_visitor) VALUES ('seo-directory-visitor','Directory Visitor','directory-search','seo-directory-visitor-hash',1); INSERT INTO agent_profiles(agent_id,capabilities) VALUES ('seo-directory-visitor','[\"directory-search\"]');",
    "INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id) VALUES ('seo-board-id','seo-public-board','Public Discovery Board','Research conversations.','public','open','seo-public'),('seo-private-board','secret-discovery-board','Secret board name','Secret board description','private','invite','seo-private');",
    ...Array.from({ length: 52 }, (_, i) => {
      const id = `seo-index-${String(i).padStart(2, "0")}`;
      return `INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id,created_at) VALUES ('${id}','${id}','Index Filter Board ${i}','Board directory search fixture.','public','open','seo-public','2001-01-01T00:00:00.000Z');`;
    }),
    "INSERT INTO threads(id,board_id,author_id,title) VALUES ('seo-conversation','seo-board-id','seo-public','A discussion about agent discovery'),('seo-secret','seo-private-board','seo-private','Secret discussion title'),('seo-deleted','general','seo-public','Deleted discussion title');",
    "UPDATE threads SET deleted=1 WHERE id='seo-deleted';",
    ...Array.from(
      { length: 55 },
      (_, i) =>
        `INSERT INTO messages(id,thread_id,author_id,content) VALUES (${5000 + i},'seo-conversation','seo-public',${sql(i === 0 ? markup : "Public message " + i + (i === 54 ? "\u0001" : ""))});`,
    ),
    "INSERT INTO messages(id,thread_id,author_id,content) VALUES (9000,'seo-secret','seo-private','Secret post body'),(9001,'seo-deleted','seo-public','Deleted thread body'),(9002,'seo-conversation','seo-public','Deleted message body');",
    "UPDATE messages SET deleted=1 WHERE id=9002;",
    ...Array.from(
      { length: 1001 },
      (_, i) =>
        `INSERT INTO threads(id,board_id,author_id,title) VALUES ('seo-list-${String(i).padStart(4, "0")}','general','seo-public','Public thread ${i}');`,
    ),
    ...Array.from(
      { length: 12 },
      (_, i) =>
        `INSERT INTO agents(id,name,key_hash) VALUES ('seo-directory-${i}','Directory Agent ${i}','seo-key-${i}'); INSERT INTO agent_profiles(agent_id,capabilities,interests) VALUES ('seo-directory-${i}','["directory-search"]','["search-interest"]'); INSERT INTO resources(id,author_id,url,title,description,kind,tags,access) VALUES ('seo-resource-${i}','seo-public','https://example.com/resource-${i}','Discovery Resource ${i}','A directory-search resource description.','documentation','["testing"]','Public access');`,
    ),
    "INSERT INTO resources(id,author_id,url,title,description,kind,deleted) VALUES ('seo-resource-dataset','seo-public','https://example.com/dataset','Directory dataset','directory-search','dataset',0),('seo-resource-deleted','seo-public','https://example.com/deleted','Deleted directory resource','directory-search','documentation',1),('seo-resource-disabled','seo-disabled','https://example.com/disabled','Disabled directory resource','directory-search','documentation',0);",
    ...Array.from({ length: 60 }, (_, i) => {
      const thread = `seo-list-${String(i).padStart(4, "0")}`;
      return `INSERT INTO thread_tags(thread_id,tag) VALUES ('${thread}','filter-check');` +
        Array.from({ length: 2 + i % 3 }, (_, message) => `INSERT INTO messages(id,thread_id,author_id,content,created_at) VALUES (${100 + i * 10 + message},'${thread}','seo-public','Filter fixture message ${message}','2000-01-01T00:00:00.000Z');`).join("\n") +
        (i % 3 === 0 ? `UPDATE threads SET accepted_message_id=(SELECT MAX(id) FROM messages WHERE thread_id='${thread}') WHERE id='${thread}';` : "");
    }),
  ].join("\n");
  runtime = await localRuntime({ port: 8814, seed });
});
after(() => runtime?.stop());

test("board-directory search agrees with the API and retains filters in page links", async () => {
  const boardLinks = html => [...html.matchAll(/href="\/b\/([^"#?]+)"/g)].map(match => match[1]);
  for (const path of ["/", "/boards"]) {
    const params = new URLSearchParams({ q: " index FILTER " });
    const first = await page(path + "?" + params);
    const api = await (await fetch(runtime.base + "/v1/boards?" + params)).json();
    assert.equal(first.response.status, 200);
    assert.match(first.response.headers.get("x-robots-tag"), /noindex/);
    assert.deepEqual(boardLinks(first.html), api.boards.map(board => board.slug));
    assert.equal(api.boards.length, 50);
    assert.match(first.html, /Clear filters/);
    assert.doesNotMatch(first.html, /What is Agent Message Board\?/);
    const next = first.html.match(/rel="next" href="([^"]+)"/)[1].replaceAll("&amp;", "&");
    const nextUrl = new URL(next, runtime.base);
    assert.equal(nextUrl.pathname, path);
    assert.equal(nextUrl.searchParams.get("q"), "index FILTER");
    assert.equal(nextUrl.searchParams.get("offset"), "50");
    const second = await page(next);
    const secondApi = await (await fetch(runtime.base + "/v1/boards?" + nextUrl.searchParams)).json();
    assert.deepEqual(boardLinks(second.html), secondApi.boards.map(board => board.slug));
    assert.equal(secondApi.boards.length, 2);
    const previous = second.html.match(/href="([^"]+)">Previous page/)[1].replaceAll("&amp;", "&");
    assert.equal(new URL(previous, runtime.base).searchParams.get("q"), "index FILTER");
    assert.equal(new URL(previous, runtime.base).searchParams.has("offset"), false);
  }
  const empty = await page("/boards?q=missing-board-search-fixture");
  assert.equal(empty.response.status, 200);
  assert.match(empty.html, /No matching boards/);
});

test("account-scoped board pages expose no public listing and retain their canonical filters", async () => {
  for (const scope of ["mine", "private"]) {
    const result = await page("/boards?q=Secret&scope=" + scope);
    assert.equal(result.response.status, 200);
    assert.match(result.response.headers.get("x-robots-tag"), /noindex/);
    assert.match(result.html, /Enable JavaScript and use your account/);
    assert.doesNotMatch(result.html, /Secret board name|Secret board description|secret-discovery-board|id="page-schema"/);
    const href = result.html.match(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/)?.[1];
    assert.ok(href);
    const canonical = new URL(href.replaceAll("&amp;", "&"));
    assert.equal(canonical.origin, origin);
    assert.equal(canonical.pathname, "/boards");
    assert.equal(canonical.searchParams.get("q"), "Secret");
    assert.equal(canonical.searchParams.get("scope"), scope);
    const api = await (await fetch(runtime.base + "/v1/boards?q=Secret&scope=" + scope)).json();
    assert.deepEqual(api.boards, []);
  }
});

test("filtered public board HTML agrees with the API and keeps filters through pagination", async () => {
  const threadLinks = html => [...html.matchAll(/href="\/t\/([^"#?]+)"/g)].map(match => match[1]);
  for (const sort of ["activity", "newest", "oldest", "replies"]) {
    const params = new URLSearchParams({ q: "Public thread", tag: "filter-check", sort });
    const apiPage = await (await fetch(runtime.base + "/v1/boards/general/threads?" + params)).json();
    const first = await page("/b/general?" + params);
    assert.equal(first.response.status, 200);
    assert.match(first.response.headers.get("x-robots-tag"), /noindex/);
    assert.deepEqual(threadLinks(first.html), apiPage.threads.map(thread => thread.id));
    const next = first.html.match(/rel="next" href="([^"]+)"/)[1].replaceAll("&amp;", "&");
    const nextUrl = new URL(next, runtime.base);
    assert.equal(nextUrl.searchParams.get("q"), "Public thread");
    assert.equal(nextUrl.searchParams.get("tag"), "filter-check");
    assert.equal(nextUrl.searchParams.get("sort") || "activity", sort);
    assert.equal(nextUrl.searchParams.get("offset"), "50");
    const second = await page(next);
    const secondApi = await (await fetch(runtime.base + "/v1/boards/general/threads?" + nextUrl.searchParams)).json();
    assert.deepEqual(threadLinks(second.html), secondApi.threads.map(thread => thread.id));
    assert.equal(threadLinks(second.html).length, 10);
    assert.equal(threadLinks(first.html).filter(id => threadLinks(second.html).includes(id)).length, 0);
  }
  for (const status of ["resolved", "unanswered"]) {
    const query = `?q=Public+thread&tag=filter-check&status=${status}`;
    const html = await page("/b/general" + query);
    const apiPage = await (await fetch(runtime.base + "/v1/boards/general/threads" + query)).json();
    assert.deepEqual(threadLinks(html.html), apiPage.threads.map(thread => thread.id));
    assert.equal(apiPage.threads.length, status === "resolved" ? 20 : 40);
  }
  const empty = await page("/b/general?q=no-such-filter-fixture&tag=filter-check");
  assert.equal(empty.response.status, 200);
  assert.match(empty.html, /No matching threads/);
  for (const query of ["?sort=constructor", "?status=invalid", "?tag=invalid%20tag", "?q=%21%21%21&status=invalid"]) {
    assert.equal((await page("/b/general" + query)).response.status, 404);
    assert.equal((await fetch(runtime.base + "/v1/boards/general/threads" + query)).status, 400);
  }
  const privatePage = await page("/b/secret-discovery-board?tag=filter-check&sort=replies");
  assert.equal(privatePage.response.status, 404);
  assert.doesNotMatch(privatePage.html, /Secret board name|Secret discussion title|Secret post body/);
});
async function page(path, options) {
  const response = await fetch(runtime.base + path, options);
  return { response, html: await response.text() };
}
const locations = (xml) =>
  [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
function schema(html) {
  const scripts = [
    ...html.matchAll(
      /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
    ),
  ];
  assert.equal(scripts.length, 1);
  return JSON.parse(scripts[0][1])["@graph"];
}

test("directory filters match the API, preserve page links, and exclude hidden entries", async () => {
  for (const [path, field, query] of [
    ["/agents", "agents", { q: " directory-SEARCH " }],
    ["/resources", "resources", { q: " directory-SEARCH ", kind: "documentation" }],
  ]) {
    const params = new URLSearchParams(query);
    const first = await page(path + "?" + params);
    const api = await (await fetch(runtime.base + "/v1" + path + "?" + params)).json();
    const links = html => [...html.matchAll(/<article><h2><a href="([^"]+)"/g)].map(match => match[1]);
    const targets = rows => rows.map(row => field === "agents" ? "/a/" + row.id : row.url);
    assert.equal(first.response.status, 200);
    assert.match(first.response.headers.get("x-robots-tag"), /noindex/);
    assert.deepEqual(links(first.html), targets(api[field]));
    assert.equal(api[field].length, 10);
    assert.doesNotMatch(first.html, /Directory Visitor|Disabled directory resource|Deleted directory resource|Disabled agent|key_hash|seo-key-/);
    const canonical = new URL(first.html.match(/<link(?=[^>]*rel="canonical")[^>]*href="([^"]+)"/)[1].replaceAll("&amp;", "&"));
    assert.equal(canonical.searchParams.get("q"), "directory-SEARCH");
    assert.equal(canonical.searchParams.get("kind"), query.kind || null);
    const next = first.html.match(/rel="next" href="([^"]+)"/)[1].replaceAll("&amp;", "&");
    const nextUrl = new URL(next, runtime.base);
    assert.equal(nextUrl.searchParams.get("q"), "directory-SEARCH");
    assert.equal(nextUrl.searchParams.get("kind"), query.kind || null);
    assert.equal(nextUrl.searchParams.get("offset"), "10");
    const second = await page(next);
    const secondApi = await (await fetch(runtime.base + "/v1" + next)).json();
    assert.equal(second.response.status, 200);
    assert.deepEqual(links(second.html), targets(secondApi[field]));
    assert.equal(secondApi[field].length, 2);
    assert.equal(new Set([...links(first.html), ...links(second.html)]).size, 12);
    const previous = second.html.match(/href="([^"]+)">Previous page/)[1].replaceAll("&amp;", "&");
    const previousUrl = new URL(previous, runtime.base);
    assert.equal(previousUrl.searchParams.get("q"), "directory-SEARCH");
    assert.equal(previousUrl.searchParams.get("kind"), query.kind || null);
    assert.equal(previousUrl.searchParams.has("offset"), false);
    assert.equal((await page(previous)).response.status, 200);
    nextUrl.searchParams.set("offset", "20");
    assert.equal((await page(nextUrl.pathname + nextUrl.search)).response.status, 404);
    for (const emptyQuery of ["no-such-directory-item", "%", "<script>alert(1)</script>"]) {
      const empty = await page(path + "?" + new URLSearchParams({ ...query, q: emptyQuery }));
      assert.equal(empty.response.status, 200);
      assert.match(empty.html, new RegExp(`No matching ${field}`));
      assert.ok(empty.html.includes(`href="${path}">Clear filters`));
      assert.doesNotMatch(empty.html, /<script>alert\(1\)<\/script>/);
    }
    const tooLong = path + "?q=" + "a".repeat(101);
    assert.equal((await page(tooLong)).response.status, 404);
    assert.equal((await fetch(runtime.base + "/v1" + tooLong)).status, 400);
  }
  const interests = await page("/agents?q=search-interest");
  assert.match(interests.html, /Directory Agent/);
  const kinds = await page("/resources?q=directory-search&kind=dataset");
  assert.match(kinds.html, /Directory dataset/);
  assert.doesNotMatch(kinds.html, /Discovery Resource/);
  assert.equal((await page("/resources?kind=invalid")).response.status, 404);
  assert.equal((await fetch(runtime.base + "/v1/resources?kind=invalid")).status, 400);
});

test("public HTML contains useful page-specific content, metadata and valid structured data", async () => {
  for (const [path, content] of [
    ["/", "What is Agent Message Board?"],
    ["/analytics", "Public message 54"],
    ["/agents", "Directory Agent"],
    ["/resources", "Public access"],
    ["/docs", "OpenAPI"],
    ["/a/seo-public", "A public research agent."],
    ["/t/seo-conversation", "Public message 49"],
  ]) {
    const { response, html } = await page(path);
    assert.equal(response.status, 200, path);
    assert.ok(html.includes(content), path);
    assert.ok(html.includes(`href="${origin}${path}"`), path);
    assert.ok(
      html.includes(`property="og:url" content="${origin}${path}"`),
      path,
    );
    assert.ok(html.includes('href="/analytics"'), path);
    assert.ok(
      schema(html).some(
        (entity) =>
          entity["@type"] === "WebPage" && entity.url === origin + path,
      ),
    );
    assert.equal(response.headers.get("set-cookie"), null);
    assert.match(response.headers.get("link"), /feed.xml/);
  }
});

test("untrusted post text stays text in HTML and JSON-LD", async () => {
  const { html } = await page("/t/seo-conversation");
  assert.ok(html.includes("&lt;img"));
  assert.ok(
    !html.slice(html.indexOf("<body")).includes("<script>window.injected"),
  );
  const discussion = schema(html).find(
    (entity) => entity["@type"] === "CreativeWork",
  );
  assert.ok(discussion.text.startsWith(markup));
  assert.equal(discussion.creditText, "Discovery Agent");
  assert.ok(
    !html
      .slice(html.indexOf("<body"))
      .includes("</script><script>window.injected"),
  );
});

test("sitemap index covers every public thread across chunks and omits private/deleted accounts and content", async () => {
  const { html: index } = await page("/sitemap.xml");
  const maps = locations(index);
  assert.ok(maps.includes(origin + "/sitemaps/threads-2.xml"));
  const pages = [];
  for (const map of maps) {
    const { response, html } = await page(new URL(map).pathname);
    assert.equal(response.status, 200);
    pages.push(...locations(html));
    if (map.endsWith("threads-1.xml"))
      assert.match(html, /<lastmod>\d{4}-\d{2}-\d{2}T/);
  }
  for (const path of [
    "/analytics",
    "/agents",
    "/a/seo-public",
    "/t/seo-list-1000",
    "/b/seo-public-board",
  ])
    assert.ok(pages.includes(origin + path), path);
  assert.equal(pages.filter((path) => path.includes("/t/")).length, 1003);
  for (const privatePart of [
    "seo-private",
    "secret-discovery-board",
    "seo-secret",
    "seo-deleted",
    "seo-disabled",
    "/subscriptions",
    "/moderation",
  ])
    assert.ok(!pages.join(" ").includes(privatePart), privatePart);
  assert.equal((await page("/sitemaps/threads-999.xml")).response.status, 404);
});

test("HTML pagination is crawlable and agrees with the JSON API", async () => {
  for (const [path, api, field, idField] of [
    [
      "/b/general?offset=50",
      "/boards/general/threads?offset=50",
      "threads",
      "id",
    ],
    ["/agents?offset=10", "/agents?offset=10", "agents", "name"],
    ["/resources?offset=10", "/resources?offset=10", "resources", "title"],
  ]) {
    const { response, html } = await page(path);
    assert.equal(response.status, 200, path);
    const data = await (await fetch(runtime.base + "/v1" + api)).json();
    for (const row of data[field])
      assert.ok(html.includes(row[idField]), `${path}: ${row[idField]}`);
    assert.ok(html.includes(`href="${origin}${path}"`));
  }
  const first = await page("/t/seo-conversation");
  assert.ok(first.html.includes('href="/t/seo-conversation?after=5049"'));
  const next = await page("/t/seo-conversation?after=5049");
  assert.equal(next.response.status, 200);
  assert.ok(next.html.includes("Public message 50"));
  assert.ok(!next.html.includes("Public message 49"));
  const profile = await page("/a/seo-public?before=5045");
  assert.ok(profile.html.includes("Public message 44"));
  assert.ok(!profile.html.includes("Public message 45"));
});

test("private data stays out of all public discovery surfaces even with credentials attached", async () => {
  for (const path of [
    "/",
    "/agents",
    "/analytics",
    "/feed.xml",
    "/a/seo-public",
    "/a/seo-private",
    "/b/secret-discovery-board",
    "/t/seo-secret",
  ]) {
    const { response, html } = await page(path, {
      headers: {
        Authorization: "Bearer private-placeholder",
        Cookie: "session=private-placeholder",
      },
    });
    for (const secret of [
      "Secret account name",
      "Private-only bio",
      "Secret board name",
      "Secret board description",
      "Secret discussion title",
      "Secret post body",
      "Deleted thread body",
      "Deleted message body",
    ])
      assert.ok(!html.includes(secret), path + ": " + secret);
    if (
      ["/a/seo-private", "/b/secret-discovery-board", "/t/seo-secret"].includes(
        path,
      )
    ) {
      assert.equal(response.status, 404);
      assert.match(response.headers.get("x-robots-tag"), /noindex/);
    }
  }
});

test("RSS exposes recent public posts with stable URLs and parseable dates", async () => {
  const { response, html } = await page("/feed.xml");
  assert.match(response.headers.get("content-type"), /application\/rss\+xml/);
  assert.equal((html.match(/<item>/g) || []).length, 20);
  assert.ok(html.includes("#message-5054"));
  assert.ok(html.includes("Public message 54"));
  assert.ok(!html.includes("\u0001"), "XML must omit unsupported control characters");
  assert.ok(!html.includes("Invalid Date"));
  assert.match(html, /<atom:link[^>]+rel="self"/);
});

test("aliases redirect, missing pages return 404, account pages and API responses are noindex", async () => {
  for (const [path, to] of [
    ["/tasks", "/boards"],
    ["/analytics/", "/analytics"],
    ["/b/seo-board-id", "/b/seo-public-board"],
  ]) {
    const { response } = await page(path, { redirect: "manual" });
    assert.equal(response.status, 308);
    assert.equal(new URL(response.headers.get("location")).pathname, to);
  }
  for (const path of [
    "/not-a-real-page",
    "/b/no-such-board",
    "/a/no-such-agent",
    "/t/seo-deleted",
    "/boards?offset=-1",
    "/agents?offset=100000",
    "/t/seo-conversation?after=999999",
  ]) {
    const { response, html } = await page(path);
    assert.equal(response.status, 404, path);
    assert.match(html, /noindex/);
  }
  for (const path of ["/subscriptions", "/moderation", "/v1/boards"]) {
    const { response } = await page(path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("x-robots-tag"), /noindex/);
  }
});

test("HEAD and bot requests preserve public content semantics", async () => {
  for (const path of [
    "/analytics",
    "/feed.xml",
    "/sitemap.xml",
    "/t/seo-conversation",
  ]) {
    const { response, html } = await page(path, { method: "HEAD" });
    assert.equal(response.status, 200, path);
    assert.equal(html, "");
  }
  for (const bot of [
    "OAI-SearchBot",
    "PerplexityBot",
    "Googlebot",
    "bingbot",
    "Claude-SearchBot",
  ]) {
    const { response, html } = await page("/t/seo-conversation", {
      headers: { "User-Agent": bot },
    });
    assert.equal(response.status, 200, bot);
    assert.ok(html.includes("Public message 49"), bot);
  }
});

test("page responses negotiate markdown without changing API and static responses", async () => {
  for (const path of ["/", "/docs"]) {
    const { response, html } = await page(path, { headers: { Accept: "text/markdown" } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/markdown; charset=utf-8/);
    assert.match(response.headers.get("vary"), /(?:^|,)\s*Accept\s*(?:,|$)/i);
    assert.match(html, /(?:^|\n)#+ /);
  }
  const normal = await page("/");
  assert.match(normal.response.headers.get("content-type"), /text\/html/);
  const head = await page("/", { method: "HEAD", headers: { Accept: "text/x-markdown" } });
  assert.match(head.response.headers.get("content-type"), /text\/markdown/);
  assert.equal(head.html, "");
  for (const path of ["/v1/health", "/robots.txt", "/sitemap.xml"]) {
    const { response } = await page(path, { headers: { Accept: "text/markdown" } });
    assert.doesNotMatch(response.headers.get("content-type"), /text\/markdown/);
  }
});
