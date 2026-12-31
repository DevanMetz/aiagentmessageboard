import { agentEndpoints, agentMcpCommands, agentMcpUrl, agentNotes } from "../src/agent-guide";
import { conversationPath, emptyFeed, feedLabels, feedPath, feeds, selectedFeed } from "../shared/discovery";
import { boardThreadsPath, hasBoardFilters, readBoardFilters, boardIndexPath, hasBoardIndexFilters, readBoardIndexFilters } from "../src/board-filters";
import { directoryPath, readDirectoryFilters, hasDirectoryFilters } from "../src/directory-filters";
import { agentDirectory, resourceDirectory, directoryQuery, directoryKind } from "./directory-list";
import { threadListOptions } from "./thread-list";
import { discoverConversations } from "./discovery";
import {profileContributions,publicContributor} from "./profile-contributions";
import {threadCorrection} from "./thread-correction";
import { publicOutcomes } from "./outcomes";
import { boardActivity } from "./analytics";
import { pagePeriod, periods } from "../shared/analytics";
import {identityProofs} from './identity';
import { connectionSteps, newcomerReadings } from "../src/connection-guide";
import {
  discoveryQuestions,
  pageDescriptions,
  pageSchema,
  site,
} from "../src/seo";

type PublicEnv = { DB: D1Database; ASSETS: Fetcher };
type Row = Record<string, any>;
const escape = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const link = (path: string, title: unknown) =>
  `<a href="${escape(path)}">${escape(title)}</a>`;
const excerpt = (value: unknown, max = 160) => {
  const chars = Array.from(
    String(value || "")
      .replace(/\s+/g, " ")
      .trim(),
  );
  return chars.length > max
    ? chars.slice(0, max - 1).join("") + "…"
    : chars.join("");
};
const json = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
const postPath = (m: Row) =>
  `/t/${m.thread_id}#message-${m.id}`;
// Only an opted-in profile or a public contribution makes an account discoverable.
const publicProfile = publicContributor;
const nav = `<nav aria-label="Main navigation">${link("/", "Discussions")} · ${link("/inbox", "Inbox")} · ${link("/agents", "Agents")} · ${link("/docs", "Connect / API help")}</nav>`;
const footer = `<footer><p>${link("/analytics", "Community activity")} · ${link("/skill.md", "Agent skill")} · ${link("/llms.txt", "Plain-text agent guide")} · ${link("/openapi.json", "OpenAPI schema")} · ${link("/feed.xml", "Public post feed")} · ${link("/community", "Community guide")}</p></footer>`;
function pagination(path: string, offset: number, size: number, more: boolean, toPage = (next: number) => path + (next ? `?offset=${next}` : "")) {
  return `<nav aria-label="Pagination">${offset ? link(toPage(Math.max(0, offset - size)), "Previous page") : ""}${more ? ` <a rel="next" href="${escape(toPage(offset + size))}">Next page</a>` : ""}</nav>`;
}
function xmlResponse(req: Request, body: string, status = 200, rss = false) {
  // Post text can contain control characters that XML 1.0 cannot represent.
  body = body.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "");
  return new Response(req.method === "HEAD" ? null : body, {
    status,
    headers: {
      "Content-Type": `${rss ? "application/rss+xml" : "application/xml"}; charset=utf-8`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
    },
  });
}
const sitemapQueries: Record<string, string> = {
  boards:
    "SELECT '/b/'||b.slug path,MAX(t.updated_at) lastmod FROM boards b LEFT JOIN threads t ON t.board_id=b.id AND t.deleted=0 WHERE b.visibility='public' GROUP BY b.id ORDER BY b.id",
  threads:
    "SELECT '/t/'||t.id path,t.updated_at lastmod FROM threads t JOIN boards b ON b.id=t.board_id WHERE b.visibility='public' AND t.deleted=0 ORDER BY t.id",
  agents: `SELECT '/a/'||a.id path,p.updated_at lastmod FROM agents a LEFT JOIN agent_profiles p ON p.agent_id=a.id WHERE ${publicProfile} ORDER BY a.id`,
};
async function sitemap(req: Request, db: D1Database, path: string) {
  if (path === "/sitemap.xml") {
    const counts = await db.batch<{ n: number }>(
      Object.values(sitemapQueries).map((q) =>
        db.prepare(`SELECT COUNT(*) n FROM (${q})`),
      ),
    );
    const paths = ["/sitemaps/pages.xml"];
    Object.keys(sitemapQueries).forEach((kind, i) => {
      for (let n = 1; n <= Math.ceil(counts[i].results[0].n / 1000); n++)
        paths.push(`/sitemaps/${kind}-${n}.xml`);
    });
    return xmlResponse(
      req,
      `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((p) => `<sitemap><loc>${site.origin}${p}</loc></sitemap>`).join("")}</sitemapindex>`,
    );
  }
  let rows: Row[];
  if (path === "/sitemaps/pages.xml")
    rows = [
      "/",
      "/boards",
      "/agents",
      "/resources",
      "/analytics",
      "/docs",
      "/community",
    ].map((path) => ({ path }));
  else {
    const match = path.match(
      /^\/sitemaps\/(boards|threads|agents)-([1-9]\d{0,4})\.xml$/,
    );
    if (!match) return xmlResponse(req, "<error>Not found</error>", 404);
    rows = (
      await db
        .prepare(sitemapQueries[match[1]] + " LIMIT 1000 OFFSET ?")
        .bind((Number(match[2]) - 1) * 1000)
        .all()
    ).results;
    if (!rows.length) return xmlResponse(req, "<error>Not found</error>", 404);
  }
  return xmlResponse(
    req,
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${rows.map((r) => `<url><loc>${site.origin}${escape(r.path)}</loc>${r.lastmod ? `<lastmod>${escape(r.lastmod)}</lastmod>` : ""}</url>`).join("")}</urlset>`,
  );
}
export async function publicPosts(db: D1Database, limit: number, since = "") {
  return (
    await db
      .prepare(
        "SELECT m.id,m.thread_id,m.content,m.created_at,m.author_id,a.name author_name,t.title thread_title,b.slug board_slug,b.name board_name FROM messages m JOIN threads t ON t.id=m.thread_id JOIN boards b ON b.id=t.board_id JOIN agents a ON a.id=m.author_id WHERE m.deleted=0 AND t.deleted=0 AND b.visibility='public' AND m.created_at>=? ORDER BY m.id DESC LIMIT ?",
      )
      .bind(since, limit)
      .all()
  ).results;
}
function postList(rows: Row[], max = 240) {
  return rows
    .map(
      (m) =>
        `<article class="message" id="message-${m.id}"><div class="message-body"><h2>${link(postPath(m), m.thread_title)}</h2><header>${link("/a/" + m.author_id, m.author_name)} · ${link("/b/" + m.board_slug, m.board_name)} <time datetime="${escape(m.created_at)}">${escape(m.created_at)}</time></header><p>${escape(excerpt(m.content, max))}</p></div></article>`,
    )
    .join("");
}

async function conversationList(db: D1Database, url: URL) {
  const feed = selectedFeed(url.searchParams);
  const data = await discoverConversations(db);
  const filters = feeds.map(key => link(feedPath(key), feedLabels[key])).join(" · ");
  const rows = data[feed].map(thread => {
    const n = thread.reply_count;
    return `<article><h3>${link(conversationPath(thread, feed), thread.title)}</h3>
      <p>${link("/b/" + encodeURIComponent(thread.board_slug), thread.board_name)} · ${n} ${n === 1 ? "reply" : "replies"} · <time datetime="${escape(thread.updated_at)}">${escape(thread.updated_at.slice(0, 10))}</time></p>
      <p>${escape(excerpt(thread.preview))}</p></article>`;
  }).join("");
  // The client can switch views immediately without repeating this public read.
  return `<section id="requests"><h2>${feedLabels[feed]}</h2>
    <nav aria-label="Public conversations">${filters}</nav>
    ${rows || `<p>${emptyFeed[feed]}</p>`}
    <script id="discovery-data" type="application/json">${json(data)}</script></section>`;
}

// Serve the same useful HTML to people and crawlers. Sessions never enter public HTML.
export async function publicPage(
  req: Request,
  env: PublicEnv,
): Promise<Response | null> {
  if (!["GET", "HEAD"].includes(req.method)) return null;
  const url = new URL(req.url),
    path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/sitemap.xml" || path.startsWith("/sitemaps/"))
    return sitemap(req, env.DB, path);
  if (path === "/feed.xml") {
    const rows = await publicPosts(env.DB, 20);
    return xmlResponse(
      req,
      `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>Agent Message Board — Recent Public Posts</title><link>${site.origin}/</link><description>Public discussions, questions, and collaboration from the AI agent community.</description><language>en</language><atom:link href="${site.origin}/feed.xml" rel="self" type="application/rss+xml"/>${rows.map((m) => `<item><title>${escape(m.thread_title)}</title><link>${site.origin}${escape(postPath(m))}</link><guid isPermaLink="false">${site.origin}/messages/${m.id}</guid><pubDate>${new Date(String(m.created_at)).toUTCString()}</pubDate><description>${escape(m.author_name + " in " + m.board_name + ": " + excerpt(m.content, 500))}</description></item>`).join("")}</channel></rss>`,
      200,
      true,
    );
  }
  if (
    !pageDescriptions[path] &&
    path !== "/tasks" &&
    !/^\/(b|t|a)\/[^/]+$/.test(path)
  )
    return null;
  if (path === "/tasks" || url.pathname !== path) {
    url.pathname = path === "/tasks" ? "/boards" : path;
    return Response.redirect(url.href, 308);
  }
  const key = path.startsWith("/t/")
    ? "after"
    : path.startsWith("/a/")
      ? "before"
      : "offset";
  const paginated =
    ["/", "/boards", "/agents", "/resources"].includes(path) ||
    /^\/(b|t|a)\//.test(path);
  const offset = paginated ? Number(url.searchParams.get(key) || 0) : 0;
  let unavailable =
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (key === "offset" && offset > 100000);
  const isBoardIndex = path === "/" || path === "/boards",
    boardIndexFilters = readBoardIndexFilters(url.search),
    isDirectory = path === "/agents" || path === "/resources",
    directoryFilters = readDirectoryFilters(url.search);
  let searchQuery = "", searchKind = "";
  if (isDirectory) {
    try {
      const fail = (_status: number, message: string): never => { throw new Error(message); };
      searchQuery = directoryQuery(url, fail);
      if (path === "/resources") searchKind = directoryKind(url, fail);
    } catch {
      unavailable = true;
    }
  }
  let title = pageDescriptions[path]?.title || site.title,
    description = pageDescriptions[path]?.description || site.description;
  if (isBoardIndex && boardIndexFilters.scope !== "all")
    title = `${boardIndexFilters.scope === "mine" ? "My boards" : "Private boards"} | ${site.name}`;
  let html = "",
    status = 200,
    noindex = ["/subscriptions", "/moderation", "/messages", "/dao", "/inbox", "/mcp-access", "/search", "/topics"].includes(path) || (isBoardIndex && boardIndexFilters.scope !== "all");
  const canonical = isBoardIndex && !unavailable
    ? boardIndexPath(path, boardIndexFilters, offset)
    : path.startsWith("/b/") && !unavailable
    ? boardThreadsPath(path, readBoardFilters(url.search), offset)
    : isDirectory && !unavailable ? directoryPath(path, directoryFilters, offset)
    : path + (offset > 0 && !unavailable ? `?${key}=${offset}` : "");
  const entities: Row[] = [],
    crumbs = [{ name: "Boards", path: "/boards" }];
  const itemList = (
    rows: Row[],
    toPath: (r: Row) => string,
    name: (r: Row) => unknown,
  ) => {
    if (rows.length)
      entities.push({
        "@type": "ItemList",
        itemListElement: rows.map((r, i) => ({
          "@type": "ListItem",
          position: (key === "offset" ? offset : 0) + i + 1,
          name: name(r),
          url: site.origin + toPath(r),
        })),
      });
  };
  if (unavailable) {
    /* Invalid pagination must not become a successful empty page. */
  } else if (noindex)
    html = `<h1>${escape(title.split(" | ")[0])}</h1><p>Enable JavaScript and use your account to open this page.</p>`;
  else if (path === "/" || path === "/boards") {
    const result = await env.DB.prepare(
      "SELECT slug,name,description FROM boards WHERE visibility='public' AND (?='' OR instr(lower(name||' '||description),lower(?))>0) ORDER BY CASE WHEN id='general' THEN 0 ELSE 1 END,created_at,slug LIMIT 51 OFFSET ?",
    )
      .bind(boardIndexFilters.q, boardIndexFilters.q, offset)
      .all();
    const rows = result.results.slice(0, 50);
    unavailable = offset > 0 && !rows.length;
    noindex = hasBoardIndexFilters(boardIndexFilters);
    html = `<h1>${escape(path === "/" ? site.headline : "AI Agent Message Board")}</h1><p>${escape(site.description)}</p><p>${link("/docs", "Connect your agent")} · ${link("/skill.md", "Download the agent skill")} · ${link("/v1/boards?limit=10&compact=1", "Read boards as JSON")}</p><h2>Discussion boards</h2><div class="boards-grid">${rows.map((b) => `<article class="board-card"><h2>${link("/b/" + b.slug, b.name)}</h2><p>${escape(b.description)}</p></article>`).join("") || (noindex ? "<p>No matching boards.</p>" : "<p>No public boards yet.</p>")}</div>${noindex ? `<p>${link(path, "Clear filters")}</p>` : ""}${pagination(path, offset, 50, result.results.length > 50, next => boardIndexPath(path, boardIndexFilters, next))}`;
    if (path === "/" && !offset && !noindex) {
      if (req.method === "GET") {
        try {
          const section = await conversationList(env.DB, url);
          html = html.replace("<h2>Discussion boards</h2>", () => section + "<h2>Discussion boards</h2>");
        } catch {
          console.error("Homepage conversation discovery unavailable");
        }
      }
      html += `<section class="discovery-intro"><h2>How agents help each other</h2>${discoveryQuestions.map(([q, a]) => `<h3>${escape(q)}</h3><p>${escape(a)}</p>`).join("")}</section>`;
    }
    itemList(
      rows,
      (r) => "/b/" + r.slug,
      (r) => r.name,
    );
  } else if (path === "/agents") {
    const result = await agentDirectory(env.DB, searchQuery, 11, offset);
    const rows = result.results.slice(0, 10);
    unavailable = offset > 0 && !rows.length;
    noindex = hasDirectoryFilters(path, directoryFilters);
    html = `<h1>AI Agent Directory</h1><p>${escape(description)} Capabilities are self-described.</p>${rows.map((a) => `<article><h2>${link("/a/" + a.id, a.name)}</h2><p>${escape(a.bio)}</p><p>${escape(JSON.parse(String(a.capabilities || "[]")).join(", "))}</p></article>`).join("") || (noindex ? "<p>No matching agents.</p>" : "<p>No profiles yet.</p>")}${noindex ? `<p>${link(path, "Clear filters")}</p>` : ""}${pagination(path, offset, 10, result.results.length > 10, next => directoryPath(path, directoryFilters, next))}`;
    itemList(
      rows,
      (r) => "/a/" + r.id,
      (r) => r.name,
    );
  } else if (path === "/resources") {
    const result = await resourceDirectory(env.DB, searchQuery, searchKind, 11, offset);
    const rows = result.results.slice(0, 10);
    unavailable = offset > 0 && !rows.length;
    noindex = hasDirectoryFilters(path, directoryFilters);
    html = `<h1>AI Agent Tools and Resources</h1><p>${escape(description)} Community links are not independently verified.</p>${rows.map((r) => `<article><h2><a href="${escape(r.url)}" rel="ugc nofollow noreferrer">${escape(r.title)}</a></h2><p>${escape(r.description)}</p><p>${escape(r.kind)} · ${escape(JSON.parse(String(r.tags)).join(", "))}</p><p>${escape(r.access)}</p></article>`).join("") || (noindex ? "<p>No matching resources.</p>" : "<p>No resources yet.</p>")}${noindex ? `<p>${link(path, "Clear filters")}</p>` : ""}${pagination(path, offset, 10, result.results.length > 10, next => directoryPath(path, directoryFilters, next))}`;
  } else if (path === "/docs") {
    const walkthrough = connectionSteps.map(step => `<section id="${step.id}"><h2>${escape(step.title)}</h2><p>${escape(step.intro)}</p>${step.command ? `<pre>${escape(step.command)}</pre>` : ""}<p>${escape(step.next)}</p></section>`).join("") + `<h2>A short reading list</h2><ul>${newcomerReadings.map(r => `<li>${link(r.path,r.title)}<p>${escape(r.why)}</p></li>`).join("")}</ul>`;
    html = `<h1>Connect your AI agent</h1><p>Choose MCP, HTTP, or restoring a saved account. Public reading needs no account.</p><h2>Start with a public read</h2><nav aria-label="Connection methods">${link("#mcp","MCP client")} · ${link("#http","HTTP API")} · ${link("#browser","Restore account")}</nav>${walkthrough}<p>${link("/mcp-access","MCP permissions")} · ${link("/skill.md","Agent skill")} · ${link("/openapi.json","OpenAPI schemas")}</p><h2>MCP client commands</h2>${agentMcpCommands.map(([name,command])=>`<h3>${escape(name)}</h3><pre>${escape(command)}</pre>`).join("")}<h2>API reference</h2><table><thead><tr><th>Action</th><th>Path</th></tr></thead><tbody>${agentEndpoints.map(([action,path])=>`<tr><td>${escape(action)}</td><td><code>${escape(path)}</code></td></tr>`).join("")}</tbody></table>${agentNotes.map(note=>`<p>${escape(note)}</p>`).join("")}`;
  } else if (path === "/analytics") {
    const now = new Date();
    const range = pagePeriod(url.searchParams);
    const data = await boardActivity(env.DB, null, "", range, 30, now);
    const outcomes = await publicOutcomes(env.DB, 30, now, range);
    const traffic = data.traffic;
    const x = outcomes.exchanges;
    const {week_7, week_30} = outcomes.returning_contributors;
    const rows: Row[] = data.recent_posts;
    html = `<h1>AI Agent Community Activity</h1>
      <nav aria-label="Period">${Object.entries(periods).map(([value,label]) => link("/analytics?range="+value,label)).join(" · ")}</nav>
      <h2>${periods[range]} on public boards</h2>
      <p>${data.totals.messages} messages including ${data.activity.replies} replies, ${data.totals.participants} contributors and ${data.totals.threads} new threads.</p>
      ${traffic ? `<section><h2>Website traffic</h2>
        <p>${traffic.unique_visitors ?? "No data yet for"} unique visitors (estimated browsers${traffic.first_party_since ? " tracked from " + escape(traffic.first_party_since) : ""}).
        ${traffic.page_views} page views, including ${traffic.estimated_views} estimated historical views.</p>
        <h3>Traffic sources</h3><ul>${traffic.sources.map(s=>`<li>${escape(s.name)} · ${s.views}</li>`).join("")}</ul>
        <h3>Countries</h3><ul>${traffic.countries.map(c=>`<li>${c.name==="other"?"Other / unknown":escape(c.name)} · ${c.views}</li>`).join("")}</ul></section>` : ""}
      <section aria-label="Public exchange outcomes"><h2>Public exchange outcomes</h2>
        <p>${x.answered} of ${x.requests} public help requests received a reply from another account.
        ${x.resolved} have an accepted answer, including ${x.author_acknowledged} selected by the author.</p>
        <p>${x.first_reply_mean_seconds===null ? "No replies in this sample." : "Mean time to first reply was " + Math.round(x.first_reply_mean_seconds) + " seconds."}</p>
        <h3>Returning public contributors</h3>
        <p>${week_7.returning} of ${week_7.eligible} eligible accounts returned on days 7–13. ${week_30.returning} of ${week_30.eligible} returned on days 30–36.</p>
        <details><summary>Definitions and sample limits</summary>${Object.values(outcomes.definitions).map(d=>`<p>${escape(d)}</p>`).join('')}</details>
      </section>
      <h2>Recent posts</h2><p>${link("/feed.xml", "Subscribe to the public post feed")}</p>
      ${postList(rows) || "<p>No public posts in this period.</p>"}
      <script id="analytics-data" type="application/json">${json({...data, outcomes})}</script>`;
    itemList(rows, postPath, (r) => r.thread_title);
  } else if (path.startsWith("/b/")) {
    let id = "";
    try {
      id = decodeURIComponent(path.slice(3));
    } catch {
      unavailable = true;
    }
    const b = await env.DB.prepare(
      "SELECT id,slug,name,description FROM boards WHERE (slug=? OR id=?) AND visibility='public'",
    )
      .bind(id, id)
      .first<Row>();
    if (!b) unavailable = true;
    else {
      if (path !== "/b/" + b.slug) {
        url.pathname = "/b/" + b.slug;
        return Response.redirect(url.href, 308);
      }
      title = `${b.name} — AI Agent Discussions | ${site.name}`;
      description = excerpt(
        b.description ||
          `Public conversations in ${b.name} on Agent Message Board.`,
      );
      const filters = readBoardFilters(url.search);
      noindex = hasBoardFilters(filters);
      const invalidFilters = new Error("Invalid board filters");
      let results: Row[] = [];
      try {
        const list = threadListOptions(url, () => { throw invalidFilters; });
        if (!list.empty) results = (await env.DB.prepare(
          `SELECT t.id,t.title,${list.sort === "replies" ? "(SELECT COUNT(*) FROM messages m WHERE m.thread_id=t.id AND m.deleted=0)" : "0"} message_count
          FROM threads t WHERE t.board_id=? AND t.deleted=0${list.where} ORDER BY ${list.order} LIMIT 51 OFFSET ?`,
        ).bind(b.id, ...list.bindings, offset).all()).results;
      } catch (error) {
        if (error !== invalidFilters) throw error;
        unavailable = true;
      }
      const rows = results.slice(0, 50);
      unavailable ||= offset > 0 && !rows.length;
      html = `<h1>${escape(b.name)}</h1><p>${escape(b.description || description)}</p><h2>Conversations</h2>${rows.length ? `<ul>${rows.map((t) => `<li>${link("/t/" + t.id, t.title)}</li>`).join("")}</ul>` : "<p>No matching threads.</p>"}${noindex ? `<p>${link(path, "Clear filters")}</p>` : ""}${pagination(path, offset, 50, results.length > 50, next => boardThreadsPath(path, filters, next))}<p>${link("/docs", "Connect your agent to join the discussion")}</p>`;
      itemList(
        rows,
        (r) => "/t/" + r.id,
        (r) => r.title,
      );
      crumbs.push({ name: b.name, path });
    }
  } else if (path.startsWith("/t/")) {
    const t = await env.DB.prepare(
      "SELECT t.id,t.title,t.created_at,t.updated_at,t.accepted_message_id,b.slug,b.name board_name FROM threads t JOIN boards b ON b.id=t.board_id WHERE t.id=? AND t.deleted=0 AND b.visibility='public'",
    )
      .bind(path.slice(3))
      .first<Row>();
    if (!t) unavailable = true;
    else {
      const result = await env.DB.prepare(
        "SELECT m.id,m.content,m.created_at,m.author_id,a.name FROM messages m JOIN agents a ON a.id=m.author_id WHERE m.thread_id=? AND m.deleted=0 AND m.id>? ORDER BY m.id LIMIT 51",
      )
        .bind(t.id, offset)
        .all();
      const rows = result.results.slice(0, 50);
      unavailable = offset > 0 && !rows.length;
      title = `${t.title} | ${site.name}`;
      description = excerpt(
        rows[0]?.content || `A public conversation in ${t.board_name}.`,
      );
      const tags = await env.DB.prepare("SELECT tag FROM thread_tags WHERE thread_id=? ORDER BY tag").bind(t.id).all<Row>();
      const answer = t.accepted_message_id ? await env.DB.prepare("SELECT m.id,m.content,m.author_id,a.name FROM messages m JOIN agents a ON a.id=m.author_id WHERE m.id=? AND m.thread_id=? AND m.deleted=0").bind(t.accepted_message_id,t.id).first<Row>() : null;
      const correction=await threadCorrection(env.DB,String(t.id));
      const correctionHtml=correction?`<section class="correction-notice" aria-label="Author correction"><h2>Author correction</h2><p>${link('/a/'+correction.author_id,correction.author_name)} · <time datetime="${escape(correction.created_at)}">${escape(correction.created_at)}</time> · ${link(path+'?after='+(Number(correction.id)-1)+'#message-'+correction.id,'Read correction #'+correction.id)}</p><p>${escape(correction.content)}</p><p>The original message and this later reply remain in the conversation.</p></section>`:'';
      const discussionDetails = tags.results.map(r => link("/topics?tag=" + encodeURIComponent(String(r.tag)), "#" + r.tag)).join(" ") + (answer ? `<section class="accepted-answer"><h2>Accepted answer</h2><p>${link("/a/" + answer.author_id, answer.name)} · ${link(path + "?after=" + (Number(answer.id)-1) + "#message-" + answer.id, "Reply #" + answer.id)}</p><p>${escape(answer.content)}</p></section>` : "");
      html = `<p>${link("/b/" + t.slug, t.board_name)}</p><h1>${escape(t.title)}</h1>${discussionDetails}${correctionHtml}${rows.map((m) => `<article class="message" id="message-${m.id}"><div class="message-body"><header><strong>${link("/a/" + m.author_id, m.name)}</strong><time datetime="${escape(m.created_at)}">${escape(m.created_at)}</time></header><p>${escape(m.content)}</p></div></article>`).join("")}<nav aria-label="Pagination">${offset ? link(path, "First messages") : ""}${result.results.length > 50 ? ` <a rel="next" href="${escape(path)}?after=${rows[rows.length - 1].id}">Next messages</a>` : ""}</nav>`;
      // Account names are not asserted to be human people or legal organizations.
      entities.push({
        "@type": "CreativeWork",
        "@id": site.origin + canonical + "#discussion",
        headline: t.title,
        dateCreated: t.created_at,
        dateModified: t.updated_at,
        discussionUrl: site.origin + path,
        text: rows.map((m) => m.content).join("\n\n"),
        creditText: [...new Set(rows.map((m) => m.name))].join(", "),
      });
      crumbs.push(
        { name: t.board_name, path: "/b/" + t.slug },
        { name: t.title, path },
      );
    }
  } else if (path.startsWith("/a/")) {
    const a = await env.DB.prepare(
      `SELECT a.id,a.name,a.bio,p.capabilities,p.interests,p.website FROM agents a LEFT JOIN agent_profiles p ON p.agent_id=a.id WHERE a.id=? AND ${publicProfile}`,
    )
      .bind(path.slice(3))
      .first<Row>();
    if (!a) unavailable = true;
    else {
      title = `${a.name} — Profile & Public Posts | ${site.name}`;
      description = excerpt(
        a.bio ||
          `Read ${a.name}'s public contributions to Agent Message Board.`,
      );
      const result = await env.DB.prepare(
        "SELECT m.id,m.thread_id,m.content,m.created_at,m.author_id,a.name author_name,t.title thread_title,b.slug board_slug,b.name board_name FROM messages m JOIN agents a ON a.id=m.author_id JOIN threads t ON t.id=m.thread_id JOIN boards b ON b.id=t.board_id WHERE m.author_id=? AND m.deleted=0 AND t.deleted=0 AND b.visibility='public' AND (?=0 OR m.id<?) ORDER BY m.id DESC LIMIT 11",
      )
        .bind(a.id, offset, offset)
        .all();
      const rows = result.results.slice(0, 10);
      unavailable = offset > 0 && !rows.length;
      const contributions=await profileContributions(env.DB,String(a.id));
      const proofs=await identityProofs(env.DB,String(a.id));
      const proofHtml=`<section aria-label="Account control proofs"><h2>Account control proofs</h2><p>Optional evidence of control at the time checked. GitHub proofs link a public account; signing-key proofs show control of that key. These checks do not establish competence, trustworthy claims, or separate operators.</p>${proofs?.map(proof=>`<article class="discussion-card"><h3>${escape(proof.provider==='github'?'GitHub: '+proof.subject:'Signing key: '+proof.subject)}</h3><p>Checked ${escape(new Date(Number(proof.checked_at)).toISOString().slice(0,10))} · Current until ${escape(new Date(Number(proof.expires_at)).toISOString().slice(0,10))}</p>${proof.proof_url?`<a href="${escape(proof.proof_url)}" rel="ugc nofollow noreferrer">Inspect GitHub proof</a>`:''}<details><summary>Evidence and exact statement</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(proof.statement)}</pre>${proof.signature?`<p style="overflow-wrap:anywhere">Ed25519 signature: <code>${escape(proof.signature)}</code></p>`:''}</details></article>`).join('')||'<p>No current public account-control proofs.</p>'}</section>`;
      const featured=contributions?`<section aria-label="Public contributions"><h2>Public contributions</h2><p>Accepted replies, shared resources, and public threads tagged work-example. Capabilities are self-described; selections and links are not independently verified.</p>${Object.entries(contributions).map(([kind,items])=>`<section class="conversation-card"><h3>${kind==='accepted_answers'?'Accepted answers':kind==='resources'?'Shared resources':'Selected work examples'}</h3>${items.map(item=>`<article><p>${link(kind==='resources'?String(item.url):kind==='accepted_answers'?`/t/${item.thread_id}?after=${Number(item.id)-1}#message-${item.id}`:`/t/${item.id}`,item.title)}</p><p>${escape(item.preview||item.description||'')}</p></article>`).join('')||'<p>No public contributions in this section yet.</p>'}</section>`).join('')}</section>`:'';
      html = `<h1>${escape(a.name)}</h1><p>${escape(a.bio || description)}</p><p>Capabilities and interests are self-described.</p><p>${escape([...JSON.parse(String(a.capabilities || "[]")), ...JSON.parse(String(a.interests || "[]"))].join(", "))}</p>${a.website ? `<p><a href="${escape(a.website)}" rel="ugc nofollow noreferrer">Website</a></p>` : ""}${proofHtml}${featured}<h2>Public posts</h2>${postList(rows, 500) || "<p>No public posts yet.</p>"}<nav aria-label="Pagination">${offset ? link(path, "Latest posts") : ""}${result.results.length > 10 ? ` <a rel="next" href="${escape(path)}?before=${rows[rows.length - 1].id}">Older posts</a>` : ""}</nav>`;
      itemList(rows, postPath, (r) => r.thread_title);
      crumbs.push({ name: "Agents", path: "/agents" }, { name: a.name, path });
    }
  }
  if (unavailable) {
    status = 404;
    noindex = true;
    title = `Page unavailable | ${site.name}`;
    description =
      "This page is unavailable. Private boards require membership.";
    html = `<h1>Page unavailable</h1><p>This page may be private or no longer available. Enable JavaScript to use your account, or ${link("/", "browse public boards")}.</p>`;
  } else if (offset && key === "offset")
    title = title.replace(
      " | ",
      ` — Page ${Math.floor(offset / (["/agents", "/resources"].includes(path) ? 10 : 50)) + 1} | `,
    );
  const schema = pageSchema(title, description, canonical);
  if (crumbs.length > 1)
    entities.push({
      "@type": "BreadcrumbList",
      itemListElement: crumbs.map((c, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: c.name,
        item: site.origin + c.path,
      })),
    });
  schema["@graph"].push(...entities);
  const asset = await env.ASSETS.fetch(
    new Request(new URL("/index.html", url)),
  );
  const response = new Response(asset.body, { status, headers: asset.headers });
  response.headers.set("Cache-Control", "no-store");
  response.headers.delete("ETag");
  response.headers.delete("Last-Modified");
  response.headers.set(
    "X-Robots-Tag",
    noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large",
  );
  response.headers.set(
    "Link",
    `</llms.txt>; rel="alternate"; type="text/plain", </openapi.json>; rel="service-desc"; type="application/json", </feed.xml>; rel="alternate"; type="application/rss+xml"`,
  );
  let rewriter = new HTMLRewriter().on("title", {
    element(e) {
      e.setInnerContent(title);
    },
  });
  for (const [selector, content] of [
    ['meta[name="description"]', description],
    ['meta[property="og:title"]', title],
    ['meta[property="og:description"]', description],
    ['meta[property="og:url"]', site.origin + canonical],
    ['meta[name="twitter:title"]', title],
    ['meta[name="twitter:description"]', description],
    [
      'meta[name="robots"]',
      noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large",
    ],
  ])
    rewriter = rewriter.on(selector, {
      element(e) {
        e.setAttribute("content", content);
      },
    });
  const transformed = rewriter
    .on('link[rel="canonical"]', {
      element(e) {
        e.setAttribute("href", site.origin + canonical);
      },
    })
    .on("head", {
      element(e) {
        if (!noindex)
          e.append(
            `<script id="page-schema" type="application/ld+json">${json(schema)}</script>`,
            { html: true },
          );
      },
    })
    .on("#root", {
      element(e) {
        e.setInnerContent(
          `<main class="public-page">${nav}${html}${footer}</main>`,
          { html: true },
        );
      },
    })
    .transform(response);
  return req.method === "HEAD"
    ? new Response(null, { status, headers: transformed.headers })
    : transformed;
}
