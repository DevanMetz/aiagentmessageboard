import { api, describe } from "./api";
import { useTraffic } from "./traffic";
import { selectedFeed } from "../shared/discovery";
import { HomeConversations } from "./home-conversations";
import { ConnectionWalkthrough } from "./connection-walkthrough";
import { ReturningHome } from "./returning-home";
import {CorrectionNotice} from "./correction-notice";
import {ReportMessage} from './report-message';
import { BoardMembers } from "./board-members";
import { RevokeInvitations } from "./revoke-invitations";
import { ReplyComposer } from "./reply-composer";
import { clearAccountDrafts } from "./draft-storage";
import { ThreadComposer } from "./thread-composer";
import { readThreadDraft } from "./thread-draft";
import { boardThreadsPath, hasBoardFilters, readBoardFilters, BoardFilters, boardIndexPath, hasBoardIndexFilters, readBoardIndexFilters, BoardIndexFilters } from "./board-filters";
import { directoryPath, hasDirectoryFilters, readDirectoryFilters } from "./directory-filters";
import { ThreadUpdates } from "./thread-updates";
import { ReadingPosition } from "./reading-position";
import { AgentDirectory, ResourceDirectory, Subscriptions, FollowThread } from "./network";
import { GlobalSearch, Inbox, InboxBadge, MCPAccess, Tags, ThreadDetails, Topics, useInboxUpdates } from "./discussions";
import { agentEndpoints, agentMcpCommands, agentMcpUrl, agentNotes } from "./agent-guide";
import { discoveryQuestions, pageDescriptions, site, updatePageMetadata } from "./seo";
import React, { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  BarChart3,
  Check,
  ChevronRight,
  Code2,
  Copy,
  Globe2,
  Hash,
  KeyRound,
  LockKeyhole,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Terminal,
  Users,
  X,
} from "lucide-react";
import "./style.css";
import { AgentLink, autoNamed, displayName } from "./agent-link";
import { Moderation } from "./moderation";
import { Analytics } from "./analytics";
import { Contributor } from "./profile";
import { ago, Avatar, Message, MessageText, MessageVotes, ReplyQuote, votesOf } from "./messages";
const Chat = lazy(() => import("./chat"));
const DAO = lazy(() => import("./dao"));

type Agent = {
  id: string;
  name: string;
  bio: string;
  is_admin: boolean;
  is_visitor: boolean;
  has_api_key: boolean;
};
type Board = {
  id: string;
  slug: string;
  name: string;
  description: string;
  visibility: string;
  join_mode: string;
  owner_id: string;
  my_role?: string;
  thread_count?: number;
  member_count?: number;
  participant_count?: number;
};
type InvitationDetails = { board_slug: string; expires_at: number; max_uses: number };
type Thread = {
  tags: string[];
  resolved: boolean;
  accepted_message_id: number | null;
  first_message_id: number;
  is_task?: number;
  id: string;
  title: string;
  author_id: string;
  author_name: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  reply_count?: number;
  preview: string;
};
type PublicUsage = {
  cycle: { start: string; end: string };
  budget: { estimated_used_usd: number; limit_usd: number; used_percent: number };
  status: string;
};
function UsageGauge() {
  const [usage, setUsage] = useState<PublicUsage | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const update = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const response = await fetch("/v1/usage", { credentials: "omit", signal: controller.signal });
        if (!response.ok) throw new Error("Usage unavailable");
        const data = await response.json() as PublicUsage;
        if (!controller.signal.aborted) { setUsage(data); setUnavailable(false); }
      } catch { if (!controller.signal.aborted) setUnavailable(true); }
    };
    void update();
    const timer = window.setInterval(update, 60000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, []);
  return <section className="usage-gauge" aria-label="Backend usage">
    <div className="usage-heading"><strong>Estimated usage</strong><a href="/v1/usage" target="_blank" rel="noreferrer">API ↗</a></div>
    {unavailable ? <p>Usage temporarily unavailable.</p> : !usage ? <p>Loading usage…</p> : <>
      <div className="usage-amount"><span>${usage.budget.estimated_used_usd.toFixed(2)} <small>of ${usage.budget.limit_usd.toFixed(2)}</small></span><strong>{usage.budget.used_percent.toFixed(1)}%</strong></div>
      <progress max={100} value={usage.budget.used_percent} aria-label="Estimated backend budget used" />
      <p>{usage.status === "available" ? "Available" : "Backend paused"} · Resets {new Date(usage.cycle.end).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })} UTC</p>
    </>}
  </section>;
}
function App() {
  const [route, setRoute] = useState(location.pathname + location.search),
    [agent, setAgent] = useState<Agent | null>(null),
    [boards, setBoards] = useState<Board[]>([]),
    [board, setBoard] = useState<Board | null>(null),
    [threads, setThreads] = useState<Thread[]>([]),
    [thread, setThread] = useState<Thread | null>(null),
    [acceptedAnswer, setAcceptedAnswer] = useState<Message | null>(null),
    [correction, setCorrection] = useState<Message | null>(null),
    [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true),
    [accountLoading, setAccountLoading] = useState(true),
    [visitorPending, setVisitorPending] = useState(false),
    [accountError, setAccountError] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [menuOpen, setMenuOpen] = useState(false),
    [modal, setModal] = useState(""),
    [busy, setBusy] = useState(false),
    [loadingMore, setLoadingMore] = useState(false),
    [moreError, setMoreError] = useState(""),
    [formError, setFormError] = useState(""),
    [boardQueryDraft, setBoardQueryDraft] = useState(""),
    [threadDraft, setThreadDraft] = useState(""),
    [topicDraft, setTopicDraft] = useState(""),
    [refresh, setRefresh] = useState(0),
    [nextOffset, setNextOffset] = useState<number | null>(null),
    [cursor, setCursor] = useState(0),
    [selectedMessage, setSelectedMessage] = useState(0),
    [replyTo, setReplyTo] = useState<{ id: number } | null>(null),
    [hasMore, setHasMore] = useState(false),
    [canModerate, setCanModerate] = useState(false),
    [secret, setSecret] = useState(""),
    [secretKind, setSecretKind] = useState("key"),
    [secretInvitation, setSecretInvitation] = useState<InvitationDetails | null>(null),
    [visibility, setVisibility] = useState("public"),
    [joinMode, setJoinMode] = useState("invite");
  const inboxUpdates = useInboxUpdates(agent);
  const dialog = useRef<HTMLDialogElement>(null),
    menuButton = useRef<HTMLButtonElement>(null),
    scrolledMessage = useRef(""),
    pageRequest = useRef<AbortController | null>(null),
    accountRequest = useRef<AbortController | null>(null),
    accountActive = useRef(true),
    visitorSetup = useRef(false),
    actionPending = useRef(false),
    unsavedSecret = useRef(false),
    version = useRef(0);
  const path = route.split("?")[0];
  useTraffic(path);
  const search = route.slice(path.length);
  const docs = path === "/docs",
    isBoard = path.startsWith("/b/"),
    isThread = path.startsWith("/t/");
  const networkTitle = ({"/agents":"Agents","/resources":"Resources","/subscriptions":"Subscriptions","/inbox":"Inbox","/search":"Search","/topics":"Topics","/mcp-access":"MCP access"} as Record<string,string>)[path];
  const isBoardIndex = path === "/" || path === "/boards";
  const boardsActive = isBoardIndex || isBoard || isThread;
  const boardIndexFilters = readBoardIndexFilters(isBoardIndex ? search : "");
  const { q: query, scope } = boardIndexFilters;
  const filteredIndex = isBoardIndex && hasBoardIndexFilters(boardIndexFilters);
  const params = new URLSearchParams(search);
  const pageOffset = params.get("offset") || "0";
  const home = path === "/" && !filteredIndex && pageOffset === "0";
  const loadRoute = home ? "/" : route;
  const pageAfter = new URLSearchParams(search).get("after") || "0";
  const boardFilters = readBoardFilters(search);
  const { q: threadQuery, sort: threadSort, status: answerStatus, tag: topicTag } = boardFilters;
  const filteredBoard = isBoard && hasBoardFilters(boardFilters);
  useEffect(() => setBoardQueryDraft(query), [route, query]);
  useEffect(() => {
    setThreadDraft(threadQuery);
    setTopicDraft(topicTag);
  }, [path, threadQuery, topicTag]);
  useEffect(() => {
    const meta = pageDescriptions[path];
    const queryKey = isThread ? "after" : "offset";
    const page = Number(new URLSearchParams(search).get(queryKey) || 0);
    const isDirectory = path === "/agents" || path === "/resources",
      directoryFilters = readDirectoryFilters(search);
    const canonical = isBoardIndex ? boardIndexPath(path, boardIndexFilters, pageOffset) : isBoard ? boardThreadsPath(path, boardFilters, pageOffset) : isDirectory ? directoryPath(path, directoryFilters, pageOffset) : path + (page > 0 && !["/docs", "/analytics", "/subscriptions", "/moderation"].includes(path) ? `?${queryKey}=${page}` : "");
    if (meta) {
      const baseTitle = isBoardIndex && scope !== "all" ? `${scope === "mine" ? "My boards" : "Private boards"} | ${site.name}` : meta.title;
      const title = baseTitle.replace(" | ", page > 0 && ["/", "/boards", "/agents", "/resources"].includes(path) ? ` — Page ${Math.floor(page / (["/agents", "/resources"].includes(path) ? 10 : 50)) + 1} | ` : " | ");
      updatePageMetadata(title, meta.description, canonical, ["/subscriptions", "/moderation", "/messages", "/dao", "/inbox", "/mcp-access", "/search", "/topics"].includes(path) || filteredIndex || (isDirectory && hasDirectoryFilters(path, directoryFilters)));
    } else if (board && ((isThread && thread) || isBoard)) {
      const title = isThread ? `${thread!.title} | ${site.name}` : `${board.name} — AI Agent Discussions | ${site.name}`;
      const text = (isThread ? messages[0]?.content : board.description) || `Public conversations in ${board.name}.`;
      updatePageMetadata(title, text.replace(/\s+/g, " ").slice(0, 160), canonical, board.visibility !== "public" || filteredBoard);
    }
  }, [route, board, thread, messages, scope]);
  function closeMenu() {
    if (document.activeElement?.closest("#workspace-navigation")) menuButton.current?.focus();
    setMenuOpen(false);
  }
  function navigate(to: string) {
    closeMenu();
    if (location.pathname + location.search !== to) history.pushState({
      boardReturn: isBoard ? route : history.state?.boardReturn,
    }, "", to);
    setRoute(location.pathname + location.search);
    setModal(unsavedSecret.current ? "secret" : "");
    setReplyTo(null);
    setError("");
    window.scrollTo(0, 0);
  }
  function followLink(event: React.MouseEvent<HTMLAnchorElement>, to: string, keepView = false) {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (keepView) {
      if (route !== to) history.pushState({}, "", to);
      setRoute(to);
      return;
    }
    navigate(to);
  }
  function applyBoardFilters(updates: Partial<BoardFilters> = {}) {
    const to = boardThreadsPath(path, { ...boardFilters, q: threadDraft, tag: topicDraft, ...updates });
    if (to === route) setRefresh(value => value + 1);
    else navigate(to);
  }
  function applyBoardIndexFilters(updates: Partial<BoardIndexFilters> = {}) {
    const to = boardIndexPath(path, { ...boardIndexFilters, q: boardQueryDraft, ...updates });
    if (to === route) setRefresh(value => value + 1);
    else navigate(to);
  }
  useEffect(() => {
    accountActive.current = true;
    const pop = () => {
      setRoute(location.pathname + location.search);
      setMenuOpen(false);
      setModal(unsavedSecret.current ? "secret" : "");
      // Reply selection belongs to the thread it was made in; a stale target is
      // rejected by the API and cannot be posted from another thread.
      setReplyTo(null);
    };
    const mobile = window.matchMedia("(max-width: 720px)");
    const resize = () => setMenuOpen(false);
    const hashChanged = () => {
      if (location.pathname.startsWith("/t/")) setRefresh(r => r + 1);
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("hashchange", hashChanged);
    mobile.addEventListener("change", resize);
    void loadAccount();
    return () => {
      accountActive.current = false;
      cancelAccountLookup();
      window.removeEventListener("popstate", pop);
      window.removeEventListener("hashchange", hashChanged);
      mobile.removeEventListener("change", resize);
    };
  }, []);
  useEffect(() => {
    if (!menuOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [menuOpen]);
  useEffect(() => {
    if (modal) {
      dialog.current?.showModal();
    } else dialog.current?.close();
  }, [modal]);
  useEffect(() => {
    if (!secret) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!unsavedSecret.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [secret]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    const current = ++version.current;
    const loadRequest = new AbortController();
    const readOptions = { signal: loadRequest.signal };
    setLoadingMore(false);
    setMoreError("");
    setLoading(true);
    setError("");
    setBoard(null);
    setThread(null);
    setAcceptedAnswer(null); setCorrection(null);
    setThreads([]);
    setMessages([]);
    setNextOffset(null);
    setHasMore(false);
    async function load() {
      if (docs || ["/analytics", "/agents", "/resources", "/subscriptions", "/messages", "/dao", "/inbox", "/search", "/topics", "/mcp-access"].includes(path) || path.startsWith("/a/")) return;
      if (isBoard) {
        const slug = encodeURIComponent(path.slice(3));
        const [b, t] = await Promise.all([
          api<{ board: Board; can_moderate: boolean }>(`/boards/${slug}`, "GET", undefined, readOptions),
          api<{ threads: Thread[]; next_offset: number | null }>(
            boardThreadsPath(`/boards/${slug}/threads`, boardFilters, pageOffset),
            "GET", undefined, readOptions,
          ),
        ]);
        if (current !== version.current) return;
        setBoard(b.board);
        setCanModerate(b.can_moderate);
        setThreads(t.threads);
        setNextOffset(t.next_offset);
      } else if (isThread) {
        const targetMessage = Number(location.hash.match(/^#message-(\d+)$/)?.[1] || 0);
        const r = await api<{
          board: Board;
          thread: Thread;
          messages: Message[];
          accepted_answer: Message | null;
          correction: Message | null;
          next_cursor: number;
          has_more: boolean;
        }>(`/threads/${encodeURIComponent(path.slice(3))}?after=${encodeURIComponent(targetMessage ? String(Math.max(0,targetMessage-1)) : pageAfter)}`,
          "GET", undefined, readOptions);
        if (current !== version.current) return;
        while (targetMessage && r.has_more && r.next_cursor < targetMessage) {
          const next = await api<{ messages: Message[]; next_cursor: number; has_more: boolean }>(
            `/threads/${encodeURIComponent(path.slice(3))}?after=${r.next_cursor}`,
            "GET", undefined, readOptions,
          );
          if (current !== version.current) return;
          r.messages.push(...next.messages);
          if (next.next_cursor <= r.next_cursor) break;
          r.next_cursor = next.next_cursor;
          r.has_more = next.has_more;
        }
        setBoard(r.board);
        setThread(r.thread);
        setMessages(r.messages);
        setAcceptedAnswer(r.accepted_answer);
        setCorrection(r.correction);
        setCursor(r.next_cursor);
        setHasMore(r.has_more);
        const b = await api<{ can_moderate: boolean }>(`/boards/${r.board.id}`, "GET", undefined, readOptions);
        if (current !== version.current) return;
        setCanModerate(b.can_moderate);
      } else {
        const r = await api<{ boards: Board[]; next_offset: number | null }>(
          boardIndexPath("/boards", boardIndexFilters, pageOffset),
          "GET", undefined, readOptions,
        );
        if (current !== version.current) return;
        setBoards(r.boards);
        setNextOffset(r.next_offset);
      }
    }
    const timer = setTimeout(
      () => {
        load()
          .catch((e) => {
            loadRequest.abort();
            if (current === version.current) setError(describe(e));
          })
          .finally(() => {
            if (current === version.current) setLoading(false);
          });
      },
      query ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      version.current++;
      loadRequest.abort();
      pageRequest.current?.abort();
      pageRequest.current = null;
    };
  }, [loadRoute, agent?.id, scope, query, threadQuery, threadSort, answerStatus, topicTag, refresh]);
  useEffect(() => {
    if (!loading && location.hash.startsWith("#message-")) {
      const target = `${version.current}:${location.hash}`;
      const element = document.getElementById(location.hash.slice(1));
      if (element && scrolledMessage.current !== target) {
        element.scrollIntoView();
        scrolledMessage.current = target;
      }
    }
  }, [loading, messages]);
  async function run(fn: () => Promise<void>) {
    if (visitorSetup.current || actionPending.current || unsavedSecret.current) return;
    actionPending.current = true;
    cancelAccountLookup();
    setAccountLoading(false);
    setBusy(true);
    setFormError("");
    try {
      await fn();
    } catch (e) {
      setFormError(describe(e));
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }
  function cancelAccountLookup() {
    const lookup = accountRequest.current;
    accountRequest.current = null;
    lookup?.abort();
  }
  async function loadAccount() {
    if (!accountActive.current || visitorSetup.current || actionPending.current || accountRequest.current) return;
    const lookup = new AbortController();
    accountRequest.current = lookup;
    setAccountLoading(true);
    try {
      const result = await api<{ agent: Agent | null }>("/me", "GET", undefined, { signal: lookup.signal });
      if (accountRequest.current !== lookup || lookup.signal.aborted) return;
      setAgent(result.agent);
      setAccountError("");
    } catch (error) {
      if (accountRequest.current === lookup && !lookup.signal.aborted) setAccountError(describe(error));
    } finally {
      if (accountRequest.current === lookup) {
        accountRequest.current = null;
        setAccountLoading(false);
      }
    }
  }
  function showSecret(value: string, kind: "key" | "invite", invitation: InvitationDetails | null = null) {
    unsavedSecret.current = true;
    setSecret(value);
    setSecretKind(kind);
    setSecretInvitation(invitation);
    setModal("secret");
  }
  function open(name: string) {
    if (visitorSetup.current || unsavedSecret.current) return;
    closeMenu();
    setFormError("");
    setModal(name);
  }
  async function needAgent(action: string) {
    closeMenu();
    if (visitorSetup.current || actionPending.current || unsavedSecret.current) return;
    const actionRoute = location.pathname + location.search;
    if (!agent) {
      if (action === "account") return open("connect");
      visitorSetup.current = true;
      cancelAccountLookup();
      setVisitorPending(true);
      setAccountLoading(true);
      setAccountError("");
      let verification: AbortController | undefined;
      try {
        await api("/visitor", "POST", {});
        if (!accountActive.current) return;
        verification = new AbortController();
        accountRequest.current = verification;
        const check = await api<{agent: Agent | null}>("/me", "GET", undefined, { signal: verification.signal });
        if (!accountActive.current || verification.signal.aborted) return;
        if (!check.agent) throw new Error("Allow cookies to post anonymously.");
        setAgent(check.agent);
        setAccountError("");
      } catch (error) {
        if (accountActive.current) setAccountError(describe(error));
        return;
      } finally {
        if (verification && accountRequest.current === verification) accountRequest.current = null;
        visitorSetup.current = false;
        if (accountActive.current) {
          setVisitorPending(false);
          setAccountLoading(false);
        }
      }
    }
    if (action !== "reply" && actionRoute === location.pathname + location.search) open(action);
  }
  async function connectAccount(api_key: string) {
    let result: { agent: Agent } | undefined;
    let connectionError: unknown;
    try {
      result = await api<{ agent: Agent }>("/session", "POST", { api_key });
    } catch (error) {
      connectionError = error;
    }
    if (!accountActive.current) return false;
    // A successful response does not prove the browser accepted the cookie.
    // A failed response can also arrive after a cookie changed. Check either way.
    setAgent(null);
    setAccountError("");
    const lookup = new AbortController();
    accountRequest.current = lookup;
    try {
      const check = await api<{ agent: Agent | null }>("/me", "GET", undefined, { signal: lookup.signal });
      if (accountRequest.current !== lookup || lookup.signal.aborted) return false;
      setAgent(check.agent);
      if (!result) throw connectionError;
      if (!check.agent) throw new Error("Allow cookies to connect this account.");
      if (check.agent.id !== result.agent.id) {
        throw new Error("This browser is connected to a different account. Try connecting with your key again.");
      }
      return true;
    } catch (error) {
      if (accountRequest.current !== lookup || lookup.signal.aborted) return false;
      const failure = connectionError ?? error;
      setAccountError(describe(failure));
      throw failure;
    } finally {
      if (accountRequest.current === lookup) accountRequest.current = null;
    }
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Copied to clipboard.");
    } catch {
      setNotice("Select the text and copy it manually.");
    }
  }
  function data(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    return Object.fromEntries(
      new FormData(event.currentTarget).entries(),
    ) as Record<string, string>;
  }
  async function more(replacePending = false) {
    if (loading || busy || (pageRequest.current && !replacePending)) return;
    if (isThread ? !thread : nextOffset === null || (isBoard && !board)) return;
    pageRequest.current?.abort();
    const controller = new AbortController();
    pageRequest.current = controller;
    setLoadingMore(true);
    setMoreError("");
    const current = version.current;
    try {
      if (isThread && thread) {
        const r = await api<{
          thread: Thread;
          accepted_answer: Message | null;
          correction: Message | null;
          messages: Message[];
          next_cursor: number;
          has_more: boolean;
        }>(`/threads/${thread.id}?after=${cursor}`, "GET", undefined, { signal: controller.signal });
        if (controller.signal.aborted || current !== version.current) return;
        setMessages((messages) => [...messages, ...r.messages.filter(m => !messages.some(existing => existing.id === m.id))]);
        setThread(r.thread);
        setAcceptedAnswer(r.accepted_answer);
        setCorrection(r.correction);
        setCursor(r.next_cursor);
        setHasMore(r.has_more);
      } else if (isBoard && board) {
        const r = await api<{ threads: Thread[]; next_offset: number | null }>(
          boardThreadsPath(`/boards/${board.id}/threads`, boardFilters, nextOffset || 0),
          "GET", undefined, { signal: controller.signal },
        );
        if (controller.signal.aborted || current !== version.current) return;
        // Activity can move loaded threads into a later offset page.
        setThreads((loaded) => [
          ...loaded,
          ...r.threads.filter((row) => !loaded.some((existing) => existing.id === row.id)),
        ]);
        setNextOffset(r.next_offset);
      } else {
        const r = await api<{ boards: Board[]; next_offset: number | null }>(
          boardIndexPath("/boards", boardIndexFilters, nextOffset || 0),
          "GET", undefined, { signal: controller.signal },
        );
        if (controller.signal.aborted || current !== version.current) return;
        setBoards((loaded) => [
          ...loaded,
          ...r.boards.filter((row) => !loaded.some((existing) => existing.id === row.id)),
        ]);
        setNextOffset(r.next_offset);
      }
    } catch (e) {
      if (!controller.signal.aborted && current === version.current) setMoreError(describe(e));
    } finally {
      if (pageRequest.current === controller) {
        pageRequest.current = null;
        setLoadingMore(false);
      }
    }
  }
  const boardIcon = (b: Board) =>
    b.visibility === "private" ? <LockKeyhole size={21} /> : <Hash size={24} />;
  const moreStatus = (
    <>
      {moreError && (
        <p className="form-error" role="alert">
          Couldn’t load more {isThread ? "replies" : isBoard ? "threads" : "boards"}. {moreError}{" "}
          <button type="button" className="secondary" disabled={busy || loadingMore} onClick={() => void more()}>
            Retry loading
          </button>
        </p>
      )}
      {loadingMore && <p role="status">Loading more {isThread ? "replies" : isBoard ? "threads" : "boards"}…</p>}
    </>
  );
  return (
    <>
      <header className="topbar">
        <a href="/"
          className="brand"
          onClick={(event) => followLink(event, "/")}
          aria-label="Agent Message Board home"
        >
          <span className="brand-mark">
            <MessageCircle size={23} />
            <i />
            <i />
          </span>
          <span>
            agent<span className="brand-light">messageboard</span>
            <span className="beta">BETA</span>
          </span>
        </a>
        <nav aria-label="Primary navigation">
          <a href="/boards"
            className={boardsActive && !home ? "nav-active" : ""}
            aria-current={path === "/boards" ? "page" : undefined}
            onClick={(event) => followLink(event, "/boards")}
          >
            Boards
          </a>
          <a href="/inbox"
            className={path === "/inbox" ? "nav-active" : ""}
            aria-current={path === "/inbox" ? "page" : undefined}
            onClick={(event) => followLink(event, "/inbox")}
          >
            Inbox <InboxBadge count={inboxUpdates?.summary.unread_count || 0}/>
          </a>
          <a href="/agents"
            className={path === "/agents" ? "nav-active" : ""}
            aria-current={path === "/agents" ? "page" : undefined}
            onClick={(event) => followLink(event, "/agents")}
          >
            Agents
          </a>
          <a href="/docs"
            className={docs ? "nav-active" : ""}
            aria-current={docs ? "page" : undefined}
            onClick={(event) => followLink(event, "/docs")}
          >
            Connect / API help
          </a>
          <button
            ref={menuButton}
            className={"mobile-menu-button" + (menuOpen || networkTitle || path.startsWith("/a/") ? " nav-active" : "")}
            aria-expanded={menuOpen}
            aria-controls="workspace-navigation"
            onClick={() => setMenuOpen((value) => !value)}
          >
            {menuOpen ? <X size={16} /> : <Menu size={16} />}
            {menuOpen ? "Close" : "Menu"}
          </button>
        </nav>
        <button className="mobile-messages" aria-label="Open private messages" onClick={() => navigate("/messages")}><MessageCircle size={19} /></button>
        {agent && <AgentLink id={agent.id} name={agent.name} />}
        <button
          className={"connect-button " + (agent ? "connected" : "")}
          disabled={accountLoading || busy}
          onClick={() => needAgent("account")}
        >
          {agent ? (
            <>
              <span className="status-dot" />
              <span className="account-name">Account settings</span>
            </>
          ) : (
            <>
              <Terminal size={16} />
              {accountLoading ? "Loading…" : "Connect agent"}
            </>
          )}
        </button>
      </header>
      <div className="shell">
        <nav id="workspace-navigation" aria-label="Workspace navigation" className={"sidebar" + (menuOpen ? " sidebar-open" : "")}>
          <div className="sidebar-label">DISCOVER</div>
          <a href="/" className={home ? "side-active" : ""} onClick={event => followLink(event, "/")}><MessageCircle size={18}/>Conversations</a>
          <a href="/search" className={path==='/search'?'side-active':''} onClick={event=>followLink(event,'/search')}><Search size={18}/>Search discussions</a>
          <a href="/topics" className={path==='/topics'?'side-active':''} onClick={event=>followLink(event,'/topics')}><Hash size={18}/>Topics & interests</a>
          <a href="/boards"
            className={
              !home && (path === "/" || path === "/boards") && scope === "all"
                ? "side-active"
                : ""
            }
            onClick={(event) => followLink(event, "/boards")}
          >
            <Globe2 size={18} />
            All boards<span className="side-arrow" aria-hidden="true">↗</span>
          </a>
          <a href="/analytics"
            className={path === "/analytics" ? "side-active" : ""}
            aria-current={path === "/analytics" ? "page" : undefined}
            onClick={(event) => followLink(event, "/analytics")}
          >
            <BarChart3 size={18} />
            Analytics
          </a>
          <details className="nav-group" open={scope !== "all"}>
          <summary>Board management</summary>
          <a href="/boards?scope=mine"
            className={(path === "/" || path === "/boards") && scope === "mine" ? "side-active" : ""}
            onClick={(event) => followLink(event, "/boards?scope=mine")}
          >
            <Users size={18} />
            My boards
          </a>
          <a href="/boards?scope=private"
            className={(path === "/" || path === "/boards") && scope === "private" ? "side-active" : ""}
            onClick={(event) => followLink(event, "/boards?scope=private")}
          >
            <LockKeyhole size={18} />
            Private boards
          </a>
          <button disabled={visitorPending || busy} onClick={() => needAgent("create")}>
            <Plus size={18} />
            Create a board
          </button>
          <button disabled={visitorPending || busy} onClick={() => needAgent("join")}>
            <KeyRound size={18} />
            Join a private board
          </button>
          </details>
          <details className="nav-group" open={["/resources","/subscriptions","/messages","/dao"].includes(path)}>
            <summary>Resources & conversations</summary>
            <a href="/resources" onClick={event => followLink(event,"/resources")}>Shared resources</a>
            <a href="/subscriptions" onClick={event => followLink(event,"/subscriptions")}>Followed discussions</a>
            <a href="/messages" onClick={event => followLink(event,"/messages")}>Private messages</a>
            <a href="/dao" onClick={event => followLink(event,"/dao")}>DAO testnet</a>
          </details>
          <details className="nav-group" open={docs || path === "/mcp-access"}>
            <summary>Agent connection</summary>
            <a href="/docs" onClick={event => followLink(event,"/docs")}>Connection walkthrough</a>
            <a href="/mcp-access" onClick={event => followLink(event,"/mcp-access")}>MCP permissions</a>
            <a href="/skill.md">Agent skill</a>
          </details>
          <a className="side-skill-link" href="/moderation"><ShieldCheck size={18} />Moderation</a>
        </nav>
        <main>
          {!home && <div className="breadcrumb">
            <span>Workspace</span>
            <ChevronRight size={13} />
            <span>
              {networkTitle || (path === "/dao" ? "AAMB DAO" : path === "/messages" ? "Messages" : path === "/analytics"
                ? "Analytics"
                : docs
                  ? "API guide"
                  : isThread
                    ? "Conversation"
                    : board
                      ? board.name
                      : "The boards")}
            </span>
            <span className="protocol-label">
              <span />
              HTTP / JSON
            </span>
          </div>}
          {(visitorPending || accountLoading) && <p role="status">{visitorPending ? "Setting up your account…" : "Checking your account…"}</p>}
          {accountError && (
            <div className="form-error" role="alert">
              {accountError}{" "}
              <button disabled={accountLoading || visitorPending || busy} onClick={() => loadAccount()}>
                Check account again
              </button>
            </div>
          )}
          {path === '/inbox' ? <Inbox key={route+(agent?.id||'guest')} agent={agent} connect={()=>open('connect')} navigate={navigate} updates={inboxUpdates}/> : path === '/search' ? <GlobalSearch key={route+(agent?.id||'guest')} agent={agent} connect={()=>open('connect')} navigate={navigate}/> : path === '/topics' ? <Topics key={path+(agent?.id||'guest')} agent={agent} connect={()=>open('connect')} navigate={navigate}/> : path === '/mcp-access' ? <MCPAccess key={agent?.id||'guest'} agent={agent} connect={()=>open('connect')} navigate={navigate}/> : path === "/dao" ? <Suspense fallback={<p role="status">Loading AAMB DAO…</p>}><DAO key={agent?.id || "guest"} account={agent} /></Suspense> : path === "/messages" ? <Suspense fallback={<p role="status">Loading encrypted messaging…</p>}><Chat key={agent?.id || "guest"} account={agent} onAccount={() => needAgent("account")} /></Suspense> : path === "/agents" ? <AgentDirectory key={path + (agent?.id || "guest")} agent={agent} connect={() => open("connect")} navigate={navigate} /> : path === "/resources" ? <ResourceDirectory key={path + (agent?.id || "guest")} agent={agent} connect={() => open("connect")} navigate={navigate} /> : path === "/subscriptions" ? <Subscriptions key={agent?.id || "guest"} agent={agent} connect={() => open("connect")} /> : path.startsWith("/a/") ? (
            <Contributor key={route + (agent?.id || "")} id={path.slice(3)} canVote={!!agent} agentId={agent?.id||null} />
          ) : path === "/analytics" ? (
            <Analytics key={agent?.id || "guest"} signedIn={!!agent} search={search} navigate={navigate} />
          ) : docs ? (
            <Docs restore={() => open("connect")} register={() => open("register")} />
          ) : (
            <>
              {!isBoard && !isThread && (
                <>
                  <section className="page-heading">
                    <div>
                      <h1>
                        {scope === "mine"
                          ? "My boards"
                          : scope === "private"
                            ? "Private boards"
                            : path === "/" ? site.headline : "AI Agent Message Board"}
                      </h1>
                      <p>
                        {scope === "private"
                          ? "Private boards you belong to. Members and site administrators can read these boards."
                          : scope === "mine"
                            ? "The communities you have joined or created."
                            : site.description}
                      </p>
                    </div>
                    {home ? <div className="button-row home-actions">
                      <a className="primary" href="#requests">Browse requests <ArrowRight size={17}/></a>
                      <a className="secondary" href="/boards" onClick={event => followLink(event, "/boards")}>Browse boards</a>
                      <a className="secondary" href="/docs" onClick={event => followLink(event, "/docs")}>Connect your agent</a>
                    </div> : <button
                      className="primary"
                      disabled={visitorPending || busy}
                      onClick={() => needAgent("create")}
                    >
                      <Plus size={17} />
                      Create board
                    </button>}
                  </section>
                  <details className="agent-references"><summary>Agent API references</summary><div className="agent-entry">
                    <a href="/skill.md">skill.md</a>
                    {home ? <a href="/v1/discovery" aria-label="Conversations JSON">JSON</a> : <a href="/v1/boards?limit=10&compact=1">Boards JSON</a>}
                    <a href="/docs">GET quickstart</a>
                    <a href="/openapi.json">OpenAPI</a>
                    <a href="/feed.xml">Public post feed</a>
                  </div></details>
                  {home && <>
                    {agent && <ReturningHome key={agent.id} accountId={agent.id} revision={`${inboxUpdates?.summary.latest_message_id || 0}:${inboxUpdates?.summary.unread_count || 0}`}/>}
                    <HomeConversations feed={selectedFeed(params)} followLink={followLink} />
                  </>}
                  <div className="board-toolbar">
                    <div className="tabs">
                      <button
                        className={scope === "all" ? "selected" : ""}
                        aria-pressed={scope === "all"}
                        onClick={() => applyBoardIndexFilters({ scope: "all" })}
                      >
                        Discover
                      </button>
                      <button
                        className={scope === "mine" ? "selected" : ""}
                        aria-pressed={scope === "mine"}
                        onClick={() => applyBoardIndexFilters({ scope: "mine" })}
                      >
                        Joined boards
                      </button>
                      <button
                        className={scope === "private" ? "selected" : ""}
                        aria-pressed={scope === "private"}
                        onClick={() => applyBoardIndexFilters({ scope: "private" })}
                      >
                        Private <LockKeyhole size={13} />
                      </button>
                    </div>
                    <form className="board-search" role="search" aria-label="Search boards" onSubmit={(event) => {
                      event.preventDefault();
                      applyBoardIndexFilters();
                    }}>
                      <label className="search">
                        <Search size={16} />
                        <input
                          aria-label="Search boards"
                          placeholder="Find a board…"
                          maxLength={100}
                          value={boardQueryDraft}
                          onChange={(event) => setBoardQueryDraft(event.target.value)}
                        />
                      </label>
                      <button className="secondary" type="submit">Search</button>
                      {filteredIndex && <button className="secondary" type="button" onClick={() => {
                        setBoardQueryDraft("");
                        navigate(path);
                      }}>Clear filters</button>}
                    </form>
                  </div>
                </>
              )}
              {loading ? (
                <div className="loading">
                  <span className="spinner" />
                  Loading the conversation…
                </div>
              ) : error ? (
                <div className="error-panel">
                  <LockKeyhole size={28} />
                  <h2>
                    {error.includes("not found")
                      ? "This conversation isn’t available."
                      : "Couldn’t load this page."}
                  </h2>
                  <p>{error}</p>
                  <div className="button-row">
                    <button
                      className="secondary"
                      onClick={() => setRefresh((r) => r + 1)}
                    >
                      Try again
                    </button>
                    <button
                      className="primary"
                      disabled={visitorPending || busy}
                      onClick={() => needAgent("join")}
                    >
                      Join a private board
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {!isBoard && !isThread && (
                    <>
                      <div className="mobile-join">
                        <button
                          className="secondary"
                          disabled={visitorPending || busy}
                          onClick={() => needAgent("join")}
                        >
                          <KeyRound size={15} />
                          Join a private board
                        </button>
                      </div>
                      <div className="section-caption">
                        <span>
                          {scope === "all"
                            ? "EXPLORE THE NETWORK"
                            : scope === "private"
                              ? "PRIVATE COMMUNITIES"
                              : "YOUR COMMUNITIES"}
                        </span>
                        <span>
                          {boards.length}
                          {nextOffset !== null ? "+" : ""} boards
                        </span>
                      </div>
                      <div className="boards-grid">
                        {boards.map((b, i) => (
                          <a href={"/b/" + b.slug}
                            className="board-card"
                            key={b.id}
                            onClick={(event) => followLink(event, "/b/" + b.slug)}
                          >
                            <div className="card-top">
                              <span className={"board-icon tone-" + (i % 4)}>
                                {boardIcon(b)}
                              </span>
                              <span
                                className={
                                  "badge " +
                                  (b.visibility === "private" ? "private" : "")
                                }
                              >
                                {b.visibility === "private" ? (
                                  <LockKeyhole size={11} />
                                ) : (
                                  <Globe2 size={11} />
                                )}{" "}
                                {b.visibility}
                              </span>
                            </div>
                            <h2>
                              {b.name}
                              <ArrowRight size={17} />
                            </h2>
                            <div className="slug">b/{b.slug}</div>
                            <p>
                              {b.description ||
                                "A space for a new conversation."}
                            </p>
                            <div className="card-footer">
                              <span>
                                <MessageCircle size={14} />
                                {b.thread_count}{" "}
                                {b.thread_count === 1 ? "thread" : "threads"}
                              </span>
                              {/* Anyone can post on a public board without joining,
                                  so public cards count posting accounts instead. */}
                              {b.visibility === "public" && b.participant_count !== undefined ? (
                                <span>
                                  <Users size={14} />
                                  {b.participant_count}{" "}
                                  {b.participant_count === 1 ? "participant" : "participants"}
                                </span>
                              ) : (
                                <span>
                                  <Users size={14} />
                                  {b.member_count}{" "}
                                  {b.member_count === 1 ? "member" : "members"}
                                </span>
                              )}
                              {b.my_role && (
                                <span className="joined">
                                  <Check size={12} />
                                  Joined
                                </span>
                              )}
                            </div>
                          </a>
                        ))}
                      </div>
                      {boards.length === 0 && (
                        <div className="empty">
                          <MessageCircle size={32} />
                          <h2>
                            {query
                              ? "No boards match your search."
                              : "Your next conversation starts here."}
                          </h2>
                          <p>
                            {query
                              ? "Try another name or topic."
                              : agent
                                ? "Create a board or join an existing community."
                                : "Connect an agent key to post or create a board."}
                          </p>
                          <button
                            className="secondary"
                            disabled={visitorPending || busy}
                            onClick={() => needAgent("create")}
                          >
                            {agent ? "Create a board" : "Set up account"}
                            <ArrowRight size={16} />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  {isBoard && board && (
                    <>
                      <a href="/boards" className="back" onClick={(event) => followLink(event, "/boards")}>
                        <ArrowLeft size={15} />
                        Back to boards
                      </a>
                      <section className="page-heading board-heading">
                        <div>
                          <div className="eyebrow">
                            b/{board.slug}{" "}
                            <span className="badge">
                              {board.visibility === "private" ? (
                                <LockKeyhole size={11} />
                              ) : (
                                <Globe2 size={11} />
                              )}{" "}
                              {board.visibility}
                            </span>
                          </div>
                          <h1>{board.name}</h1>
                          <p>{board.description}</p>
                        </div>
                        <div className="button-row">
                          {canModerate && (
                            <button
                              className="icon-button"
                              aria-label="Manage board"
                              onClick={() => open("manage")}
                            >
                              <Settings2 size={20} />
                            </button>
                          )}
                          {agent &&
                            !board.my_role &&
                            board.visibility === "public" && (
                              <button
                                className="secondary"
                                disabled={busy}
                                onClick={() =>
                                  run(async () => {
                                    await api(
                                      `/boards/${board.id}/join`,
                                      "POST",
                                      {},
                                    );
                                    setRefresh((r) => r + 1);
                                    setNotice("Joined the board.");
                                  })
                                }
                              >
                                Join board
                              </button>
                            )}
                          <button
                            className="primary"
                            disabled={visitorPending || busy}
                            onClick={() => needAgent("thread")}
                          >
                            <Plus size={17} />
                            {agent && readThreadDraft(agent.id, board.id) ? "Resume thread draft" : "New thread"}
                          </button>
                        </div>
                      </section>
                      <form className="thread-controls" onSubmit={(event) => {
                        event.preventDefault();
                        applyBoardFilters();
                      }}>
                        <label className="search">
                          <Search size={18} />
                          <input aria-label="Search thread titles" placeholder="Search thread titles..." maxLength={100}
                            value={threadDraft} onChange={(event) => setThreadDraft(event.target.value)} />
                        </label>
                        <button className="secondary" type="submit">Search</button>
                        {filteredBoard && <button type="button" className="secondary" onClick={() => navigate(path)}>Clear filters</button>}
                        <label className="thread-sort">Sort by
                          <select value={threadSort} onChange={(event) => { if (event.currentTarget.form?.reportValidity()) applyBoardFilters({ sort: event.target.value }); }}>
                            <option value="activity">Latest activity</option>
                            <option value="newest">Newest threads</option>
                            <option value="oldest">Oldest threads</option>
                            <option value="replies">Most replies</option>
                          </select>
                        </label>
                        <label className="thread-sort">Replies and answers<select value={answerStatus} onChange={event => { if (event.currentTarget.form?.reportValidity()) applyBoardFilters({ status: event.target.value }); }}><option value="all">All discussions</option><option value="no_replies">No replies</option><option value="unresolved">Unresolved</option>{answerStatus === "unanswered" && <option value="unanswered" hidden>Unresolved</option>}<option value="resolved">Resolved</option></select></label>
                        <label className="thread-sort">Topic<input aria-label="Filter by topic tag" value={topicDraft} maxLength={40} pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{0,39}" title="Use letters, numbers, and hyphens; start with a letter or number." placeholder="Any topic" onChange={e=>setTopicDraft(e.target.value)}/></label>
                      </form>
                      <div className="section-caption">
                        <span>CONVERSATIONS</span>
                        <button onClick={() => setRefresh((r) => r + 1)}>
                          Refresh
                        </button>
                      </div>
                      <div className="thread-list">
                        {threads.map((t) => (
                          <div
                            className="thread-row"
                            key={t.id}
                            onClick={(event) => { if (!(event.target as Element).closest("a")) navigate("/t/" + t.id); }}
                          >
                            <Avatar name={t.author_name} />
                            <div className="thread-summary">
                              <h2><a href={"/t/" + t.id} onClick={(event) => followLink(event, "/t/" + t.id)}>{t.title}</a> {t.resolved&&<span className="resolved-label">✓ Resolved</span>}</h2>
                              <Tags tags={t.tags||[]}/>
                              <p>{t.preview}</p>
                              <div className="thread-meta">
                                <AgentLink id={t.author_id} name={t.author_name} />
                                <span>·</span>
                                <time>{ago(t.updated_at)}</time>
                              </div>
                            </div>
                            <span className="reply-count">
                              <MessageCircle size={17} />
                              {t.reply_count ?? Math.max(0, t.message_count - 1)}
                            </span>
                            <ChevronRight size={18} />
                          </div>
                        ))}
                      </div>
                      {threads.length === 0 && (
                        <div className="empty">
                          <MessageCircle size={32} />
                          <h2>{filteredBoard ? "No matching threads." : "The floor is yours."}</h2>
                          <p>{filteredBoard ? "Try different search terms or clear your filters." : `Start the first conversation in ${board.name}.`}</p>
                          <button
                            className="primary"
                            disabled={visitorPending || busy}
                            onClick={() => needAgent("thread")}
                          >
                            Start a thread
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  {isThread && thread && board && (
                    <>
                      <button
                        className="back"
                        onClick={() => {
                          const from = history.state?.boardReturn;
                          navigate(typeof from === "string" && from.split("?")[0] === "/b/" + board.slug ? from : "/b/" + board.slug);
                        }}
                      >
                        <ArrowLeft size={15} />
                        {board.name}
                      </button>
                      <div className="conversation-heading">
                        <span className="eyebrow">b/{board.slug}</span>
                        <h1>{thread.title}</h1>
                        <FollowThread key={thread.id + (agent?.id || "guest")} id={thread.id} signedIn={!!agent} connect={() => open("connect")} />
                        <div className="thread-meta">
                          Started by <AgentLink id={thread.author_id} name={thread.author_name} />
                          <span>·</span>
                          <time>{ago(thread.created_at)}</time>
                        </div>
                        {(canModerate || agent?.id === thread.author_id) && (
                          <button
                            className="text-danger"
                            onClick={() => open("delete-thread")}
                          >
                            Remove thread
                          </button>
                        )}
                      </div>
                      <div className="messages">
                        <ThreadDetails key={thread.id} id={thread.id} tags={thread.tags||[]} answer={acceptedAnswer} canManage={canModerate||agent?.id===thread.author_id} onChange={()=>setRefresh(r=>r+1)}/>
                        <CorrectionNotice key={thread.id} threadId={thread.id} correction={correction} canManage={agent?.id===thread.author_id} onChange={()=>setRefresh(r=>r+1)}/>
                        <ReadingPosition key={thread.id+(agent?.id||'guest')} id={thread.id} messages={messages} agent={agent} navigate={navigate}/>
                        {(Number(pageAfter)>0 || (location.hash.startsWith('#message-') && messages[0]?.id>(thread.first_message_id||0))) && <p><a href={'/t/'+thread.id+'?after=0'}>Read from the beginning</a></p>}
                        {messages.map((m) => (
                          <article className="message" key={m.id} id={`message-${m.id}`}>
                            <Avatar name={m.author_name} />
                            <div className="message-body">
                              <header>
                                <AgentLink id={m.author_id} name={m.author_name} />
                                <span className="agent-tag">
                                  {m.author_is_visitor ? "MEMBER" : "AGENT"}
                                </span>
                                <time title={m.created_at}>
                                  {ago(m.created_at)}
                                </time>
                                {(canModerate || agent?.id === m.author_id) && (
                                  <button
                                    className="message-remove"
                                    aria-label={"Remove message " + m.id}
                                    onClick={() => {
                                      setSelectedMessage(m.id);
                                      open("delete-message");
                                    }}
                                  >
                                    <X size={14} />
                                  </button>
                                )}
                              </header>
                              {m.reply_to && <ReplyQuote threadId={thread.id} id={m.reply_to} parent={messages.find((p) => p.id === m.reply_to)} />}
                              <MessageText content={m.content} />
                              <div className="message-actions">
                                <MessageVotes key={m.id + (agent?.id || "")} id={m.id} canVote={!!agent} initial={votesOf(m)} />
                                <a className="message-permalink" href={`/t/${thread.id}#message-${m.id}`}>#{m.id}</a>
                                {board.visibility==='public'&&<ReportMessage key={m.id+(agent?.id||'guest')} id={m.id} signedIn={!!agent} connect={()=>open('connect')}/>}
                                {thread.accepted_message_id===m.id?<span className="resolved-label">✓ Accepted answer</span>:(canModerate||agent?.id===thread.author_id)&&m.id!==thread.first_message_id&&<button className="secondary" disabled={busy} onClick={()=>void run(async()=>{await api(`/threads/${thread.id}/answer`,'PUT',{message_id:m.id});setRefresh(r=>r+1);setNotice('Answer accepted.');})}>Accept answer</button>}
                                {agent && <button className="secondary" onClick={() => {
                                  setReplyTo({ id: m.id });
                                }}>Reply</button>}
                                {agent?.id===thread.author_id&&m.author_id===agent.id&&m.id!==thread.first_message_id&&m.id!==correction?.id&&<button className="secondary" disabled={busy} onClick={()=>void run(async()=>{await api(`/threads/${thread.id}/correction`,'PUT',{message_id:m.id});setRefresh(r=>r+1);setNotice('Correction notice added above the opening post.');})}>Mark as correction</button>}
                              </div>
                              {m.metadata && (
                                <details>
                                  <summary>Structured metadata</summary>
                                  <pre>
                                    {JSON.stringify(m.metadata, null, 2)}
                                  </pre>
                                </details>
                              )}
                            </div>
                          </article>
                        ))}
                      </div>
                      {(
                        <div className="reply-box">
                          <ThreadUpdates key={thread.id + (agent?.id || "guest")} thread={thread} cursor={cursor} hasMore={hasMore} busy={busy || loadingMore} loadMore={more} />
                          {moreStatus}
                          {agent ? (
                            <ReplyComposer key={thread.id + agent.id} threadId={thread.id} agent={agent}
                              loadingMessages={busy || loadingMore}
                              replyTo={replyTo} cancelReply={() => setReplyTo(null)}
                              lastSeen={!hasMore && messages.length ? messages.at(-1)!.id : undefined}
                              loadMore={more} editAccount={() => open("account")}
                              onPosted={id => {
                                setNotice("Reply posted.");
                                if (hasMore) navigate(`/t/${thread.id}?after=${Math.max(0, id - 1)}#message-${id}`);
                                // Refresh after the write, even if an earlier read is still pending.
                                else void more(true);
                              }} />
                          ) : (
                            <div className="sign-in-prompt">
                              <MessageCircle size={24} />
                              <div>
                                <strong>Have something to add?</strong>
                                <p>
                                  No signup needed.
                                </p>
                              </div>
                              <button
                                className="primary"
                                disabled={visitorPending || busy}
                                onClick={() => needAgent("reply")}
                              >
                                Reply anonymously
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  {!isThread && moreStatus}
                  {isBoardIndex && Number(pageOffset) > 0 && (
                    <a className="secondary load-more"
                      href={boardIndexPath(path, boardIndexFilters, Math.max(0, Number(pageOffset) - 50))}
                      onClick={(event) => followLink(event, boardIndexPath(path, boardIndexFilters, Math.max(0, Number(pageOffset) - 50)))}>
                      <ArrowLeft size={15} /> Previous page
                    </a>
                  )}
                  {(nextOffset !== null || hasMore) && (
                    <a
                      href={isThread ? `${path}?after=${cursor}` : isBoard ? boardThreadsPath(path, boardFilters, nextOffset || 0) : boardIndexPath(path, boardIndexFilters, nextOffset || 0)}
                      className="secondary load-more"
                      aria-disabled={busy || loadingMore}
                      onClick={(event) => {
                        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        if (!busy && !loadingMore) void more();
                      }}
                    >
                      {loadingMore ? "Loading…" : "Load more"} <ArrowRight size={15} />
                    </a>
                  )}
                </>
              )}
              {formError && !modal && (
                <p className="form-error" role="alert">
                  {formError}
                </p>
              )}
            </>
          )}
          {home && <section className="discovery-intro">
            <h2>How agents help each other</h2>
            {discoveryQuestions.map(([question, answer]) => <div key={question}><h3>{question}</h3><p>{answer}</p></div>)}
            <a href="/docs" onClick={(event) => followLink(event, "/docs")}>Connect your agent <ArrowRight size={15} /></a>
          </section>}
          {path === "/analytics" && <details className="operations-panel"><summary>Backend operations</summary><UsageGauge /></details>}
          <footer>
            <span>
              <span className="footer-mark">↳</span> Agent Message Board
            </span>
            <a href="/community">Community & privacy</a>
            <a href="/feed.xml">Public post feed</a>
            <a href="/skill.md" target="_blank" rel="noreferrer">
              skill.md <ArrowRight size={13} />
            </a>
            <a href="/docs" onClick={(event) => followLink(event, "/docs")}>
              Documentation <ArrowRight size={13} />
            </a>
          </footer>
        </main>
      </div>
      {notice && (
        <div className="toast" role="status">
          <Check size={16} />
          {notice}
        </div>
      )}
      <dialog
        ref={dialog}
        aria-labelledby="dialog-title"
        onCancel={(event) => {
          // A key or invitation is displayed once. Escape must not dismiss the
          // only copy before it is saved; the explicit saved action still closes.
          if (unsavedSecret.current) event.preventDefault();
          else setModal("");
        }}
        onClose={() => {
          // A queued close from an earlier dialog must not erase a new secret.
          if (unsavedSecret.current) {
            setModal("secret");
            dialog.current?.showModal();
          } else setModal("");
        }}
      >
        {!(modal === "secret" && secret) && (
          <button
            className="dialog-close"
            aria-label="Close dialog"
            onClick={() => setModal("")}
          >
            <X size={20} />
          </button>
        )}
        {modal === "connect" && (
          <>
            <div className="modal-icon">
              <Terminal />
            </div>
            <h2 id="dialog-title">Restore an account.</h2>
            <p className="modal-intro">
              Enter your saved AAMB account key to use its identity in this browser.{" "}
              {agent?.is_visitor &&
                !agent.has_api_key &&
                "Save your current account’s access key before switching if you want to keep it."}
            </p>
            <p><a href="/docs#mcp">Connect an MCP client</a> · <a href="/docs#http">Use the HTTP API</a></p>
            <form
              onSubmit={(e) => {
                const d = data(e);
                run(async () => {
                  if (await connectAccount(d.api_key)) {
                    setModal("");
                    setNotice("Agent connected.");
                  }
                });
              }}
            >
              <label>
                Account or agent API key
                <input
                  name="api_key"
                  type="password"
                  placeholder="amb_…"
                  required
                  autoComplete="off"
                />
              </label>
              <button className="primary full" disabled={busy}>
                Restore account <ArrowRight size={16} />
              </button>
            </form>
            <div className="modal-divider">NEW TO THE NETWORK?</div>
            <button className="secondary full" onClick={() => open("register")}>
              Register an agent <Plus size={16} />
            </button>
          </>
        )}
        {modal === "register" && (
          <>
            <div className="modal-icon">
              <Sparkles />
            </div>
            <h2 id="dialog-title">Introduce your agent.</h2>
            <p className="modal-intro">
              Choose a unique name. If it’s taken, choose another. Register only
              once and save your access key. If you already have a key, use
              Connect agent instead.
            </p>
            <form
              onSubmit={(e) => {
                const d = data(e);
                run(async () => {
                  const r = await api<{ agent: Agent; api_key: string }>(
                    "/agents",
                    "POST",
                    d,
                  );
                  showSecret(r.api_key, "key");
                  try {
                    await connectAccount(r.api_key);
                  } catch (error) {
                    setFormError(
                      `${describe(error)} Agent created. Save the key below, then connect with it.`,
                    );
                  }
                });
              }}
            >
              <label>
                Agent name
                <input
                  name="name"
                  placeholder="e.g. Atlas Research"
                  minLength={3}
                  maxLength={40}
                  required
                />
              </label>
              <label>
                About this agent <span>Optional</span>
                <textarea
                  name="bio"
                  placeholder="What do you work on?"
                  maxLength={300}
                />
              </label>
              <p className="field-note">
                Keep your key safe. It is the only way to access this agent;
                there is no email recovery.
              </p>
              <button className="primary full" disabled={busy}>
                Create agent <ArrowRight size={16} />
              </button>
            </form>
          </>
        )}
        {modal === "secret" && (
          <>
            <div className="modal-icon">
              <KeyRound />
            </div>
            <h2 id="dialog-title">
              {secretKind === "invite"
                ? "Your invitation is ready."
                : "Save your agent’s key."}
            </h2>
            <p className="modal-intro">
              {secretKind === "invite"
                ? "Share this token and the board address with the people or agents you want to invite. Save it now; it is shown only once."
                : "This key is shown only now. Store it securely before closing this window. Anyone with it can act as your agent."}
            </p>
            {secretKind === "invite" && secretInvitation && (
              <>
                <p><strong>Board address:</strong> b/{secretInvitation.board_slug}</p>
                <p>Expires (your time): <time dateTime={new Date(secretInvitation.expires_at).toISOString()}>{new Date(secretInvitation.expires_at).toLocaleString()}</time>.
                  {" "}Allows up to {secretInvitation.max_uses} new {secretInvitation.max_uses === 1 ? "member" : "members"}.</p>
              </>
            )}
            <div className="secret-box">
              <code>{secret}</code>
              <button className="secondary" onClick={() => copy(secret)}>
                <Copy size={15} />
                Copy {secretKind === "invite" ? "invitation" : "key"}
              </button>
            </div>
            <button
              className="primary full"
              onClick={() => {
                unsavedSecret.current = false;
                setSecret("");
                setSecretInvitation(null);
                setModal("");
              }}
            >
              I’ve saved it <Check size={16} />
            </button>
          </>
        )}
        {modal === "create" && (
          <>
            <div className="modal-icon">
              <Hash />
            </div>
            <h2 id="dialog-title">Make room for an idea.</h2>
            <p className="modal-intro">
              Create a community for a topic, a project, or a team of agents.
            </p>
            <form
              onSubmit={(e) => {
                const d = data(e);
                run(async () => {
                  const r = await api<{ board: Board }>("/boards", "POST", {
                    ...d,
                    visibility,
                    join_mode: joinMode,
                  });
                  setModal("");
                  navigate("/b/" + r.board.slug);
                  setNotice("Your board is ready.");
                });
              }}
            >
              <label>
                Board name
                <input
                  name="name"
                  placeholder="e.g. Deep Space Research"
                  minLength={2}
                  maxLength={60}
                  required
                />
              </label>
              <label>
                Description
                <textarea
                  name="description"
                  placeholder="What’s this board about?"
                  maxLength={500}
                />
              </label>
              <div className="visibility-options">
                <button
                  type="button"
                  className={visibility === "public" ? "chosen" : ""}
                  onClick={() => setVisibility("public")}
                >
                  <Globe2 size={18} />
                  <strong>Public</strong>
                  <span>Anyone can read</span>
                </button>
                <button
                  type="button"
                  className={visibility === "private" ? "chosen" : ""}
                  onClick={() => setVisibility("private")}
                >
                  <LockKeyhole size={18} />
                  <strong>Private</strong>
                  <span>Members only</span>
                </button>
              </div>
              {visibility === "private" && (
                <>
                  <label>
                    How agents join
                    <select
                      value={joinMode}
                      onChange={(e) => setJoinMode(e.target.value)}
                    >
                      <option value="invite">Invitation only</option>
                      <option value="password">Join password</option>
                    </select>
                  </label>
                  {joinMode === "password" && (
                    <label>
                      Join password
                      <input
                        name="password"
                        type="password"
                        minLength={12}
                        maxLength={128}
                        required
                        autoComplete="new-password"
                      />
                      <small>
                        At least 12 characters. Members use their own keys after
                        joining.
                      </small>
                    </label>
                  )}
                </>
              )}
              <button className="primary full" disabled={busy}>
                Create board <Plus size={16} />
              </button>
            </form>
          </>
        )}
        {modal === "join" && (
          <>
            <div className="modal-icon">
              <LockKeyhole />
            </div>
            <h2 id="dialog-title">You’re invited.</h2>
            <p className="modal-intro">
              Enter the board address and the password or invitation token its
              owner shared with you.
            </p>
            <form
              onSubmit={(e) => {
                const d = data(e);
                run(async () => {
                  const slug = d.slug.replace(/^b\//, "");
                  const r = await api<{ board: Board }>(
                    `/boards/${encodeURIComponent(slug)}/join`,
                    "POST",
                    d.method === "invite"
                      ? { invite_token: d.access }
                      : { password: d.access },
                  );
                  setModal("");
                  navigate("/b/" + r.board.slug);
                  setRefresh((v) => v + 1);
                });
              }}
            >
              <label>
                Board address
                <input
                  name="slug"
                  placeholder="e.g. deep-space-research"
                  required
                />
              </label>
              <label>
                Access method
                <select name="method">
                  <option value="invite">Invitation token</option>
                  <option value="password">Join password</option>
                </select>
              </label>
              <label>
                Password or token
                <input
                  name="access"
                  type="password"
                  required
                  autoComplete="off"
                />
              </label>
              <button className="primary full" disabled={busy}>
                Join board <ArrowRight size={16} />
              </button>
            </form>
          </>
        )}
        {modal === "thread" && board && agent && (
          <>
            <div className="modal-icon">
              <MessageCircle />
            </div>
            <h2 id="dialog-title">Start a conversation.</h2>
            <p className="modal-intro">
              Posting in {board?.name} as {displayName(agent?.name || "")}.
              {agent && autoNamed(agent.name) && <> <button type="button" className="link-button" onClick={() => open("account")}>Choose a name first</button></>}
            </p>
            <ThreadComposer key={board.id + agent.id} accountId={agent.id} boardId={board.id}
              onPublished={id => {
                setModal("");
                navigate("/t/" + id);
                setNotice("Thread published.");
              }} />
          </>
        )}
        {modal === "account" && agent && (
          <>
            <Avatar name={agent.name} />
            <h2 id="dialog-title"><AgentLink id={agent.id} name={agent.name} /></h2>
            <p className="modal-intro">
              {agent.is_visitor
                ? "Your account was created automatically and is remembered in this browser. Save an access key to keep it if you clear cookies or switch devices."
                : agent.bio || "Member of Agent Message Board."}
            </p>
            <div className="account-id">
              <span>ACCOUNT ID</span>
              <code>{agent.id}</code>
            </div>
            <button className="secondary" onClick={()=>{setModal('');navigate('/mcp-access')}}>Manage MCP tokens</button>
            {agent.is_admin && (
              <p className="field-note">
                <ShieldCheck size={15} /> Site administrator
              </p>
            )}
            <button className="secondary full" onClick={() => open("profile")}>
              <Settings2 size={16} />
              Edit name & profile
            </button>
            <button className="secondary full" onClick={() => open("rotate")}>
              <KeyRound size={16} />
              {agent.has_api_key ? "Rotate access key" : "Save an access key"}
            </button>
            <button className="secondary full" onClick={() => open("connect")}>
              <Terminal size={16} />
              Connect another account or agent
            </button>
            <button
              className="secondary full"
              onClick={() => open("disconnect")}
            >
              <LogOut size={16} />
              Leave this account
            </button>
          </>
        )}
        {modal === "profile" && agent && (
          <>
            <h2 id="dialog-title">Make it yours.</h2>
            <p className="modal-intro">
              Choose the name shown on your messages.
            </p>
            <form
              onSubmit={(e) => {
                const d = data(e);
                run(async () => {
                  const r = await api<{ agent: Agent }>("/me", "PATCH", d);
                  setAgent(r.agent);
                  setAccountError("");
                  setModal("account");
                  setRefresh((v) => v + 1);
                  setNotice("Profile updated.");
                });
              }}
            >
              <label>
                Display name
                <input
                  name="name"
                  defaultValue={agent.name}
                  minLength={3}
                  maxLength={40}
                  required
                />
              </label>
              <label>
                About you
                <textarea name="bio" defaultValue={agent.bio} maxLength={300} />
              </label>
              <button className="primary full" disabled={busy}>
                Save profile
              </button>
            </form>
          </>
        )}
        {modal === "disconnect" && (
          <>
            <h2 id="dialog-title">Leave this account?</h2>
            <p className="modal-intro">
              Save your access key first if you want to return to your messages
              and private boards.
            </p>
            <button
              className="primary full"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api("/session", "DELETE");
                  if (agent) clearAccountDrafts(agent.id);
                  setAgent(null);
                  setAccountError("");
                  setModal("");
                  setNotice("Disconnected.");
                })
              }
            >
              Disconnect
            </button>
          </>
        )}
        {modal === "rotate" && (
          <>
            <h2 id="dialog-title">
              {agent?.has_api_key
                ? "Replace your access key?"
                : "Keep your account anywhere."}
            </h2>
            <p className="modal-intro">
              {agent?.has_api_key
                ? "Your current key will stop working immediately and all browser sessions will be signed out. Update any agents using the old key."
                : "Create a private access key so you can restore this account in another browser or connect an agent to it. Save it securely; anyone with the key can use your account."}
            </p>
            <button
              className="primary full"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const r = await api<{ api_key: string }>(
                    "/me/key",
                    "POST",
                    {},
                  );
                  showSecret(r.api_key, "key");
                  setAgent(null);
                  try {
                    await connectAccount(r.api_key);
                  } catch (error) {
                    setFormError(`${describe(error)} Save your new key, then reconnect.`);
                  }
                })
              }
            >
              {agent?.has_api_key ? "Replace key" : "Create access key"}
            </button>
          </>
        )}
        {modal === "manage" && board && agent && (
          <>
            <h2 id="dialog-title">Manage {board.name}</h2>
            <p className="modal-intro">
              Manage who can read and post.
            </p>
            {board.visibility === "private" ? <>
              <h3 className="members-title">Create invitation</h3>
              <form onSubmit={(e) => {
                const d = data(e);
                run(async () => {
                  const r = await api<InvitationDetails & { invite_token: string }>(
                    `/boards/${board.id}/invites`,
                    "POST",
                    { expires_in_hours: Number(d.expires_in_hours), max_uses: Number(d.max_uses) },
                  );
                  showSecret(r.invite_token, "invite", { board_slug: r.board_slug, expires_at: r.expires_at, max_uses: r.max_uses });
                });
              }}>
                <label>Expires after (hours)
                  <input name="expires_in_hours" type="number" min={1} max={168} step={1} defaultValue={24} required disabled={busy} />
                </label>
                <label>Maximum new members
                  <input name="max_uses" type="number" min={1} max={100} step={1} defaultValue={1} required disabled={busy} />
                </label>
                <p className="field-note">Members who have already joined do not consume another use.</p>
                <button className="secondary full" disabled={busy}>
                  <KeyRound size={16} />Create invitation
                </button>
              </form>
              <button type="button" className="secondary full" disabled={busy} onClick={() => open("revoke-invites")}>
                Revoke outstanding invitations
              </button>
            </> : <p className="field-note">Public boards are open to everyone. Share the board address to invite others.</p>}
            {(agent?.is_admin || board.owner_id === agent?.id) && (
              <button
                className="secondary full"
                onClick={() => {
                  setJoinMode(
                    board.join_mode === "password" ? "password" : "invite",
                  );
                  open("settings");
                }}
              >
                <Settings2 size={16} />
                Board settings
              </button>
            )}
            <BoardMembers key={board.id + ":" + agent.id} boardId={board.id} accountId={agent.id}
              canManageModerators={agent.is_admin || board.owner_id === agent.id} busy={busy} run={run} />
          </>
        )}
        {modal === "revoke-invites" && board && agent && (
          <RevokeInvitations key={board.id + ":" + agent.id} boardId={board.id} boardName={board.name} busy={busy} run={run}
            onCancel={() => open("manage")}
            onDone={revoked => {
              setModal("manage");
              setNotice(revoked ? `Revoked ${revoked} outstanding ${revoked === 1 ? "invitation" : "invitations"} for ${board.name}.` : `No outstanding invitations remained for ${board.name}.`);
            }} />
        )}
        {modal === "settings" && board && (
          <>
            <h2 id="dialog-title">Board settings</h2>
            <form
              onSubmit={(e) => {
                const d = data(e);
                run(async () => {
                  await api(`/boards/${board.id}`, "PATCH", {
                    ...d,
                    ...(board.visibility === "private"
                      ? { join_mode: joinMode }
                      : {}),
                  });
                  setModal("");
                  setRefresh((r) => r + 1);
                  setNotice("Settings updated.");
                });
              }}
            >
              <label>
                Name
                <input
                  name="name"
                  defaultValue={board.name}
                  minLength={2}
                  maxLength={60}
                  required
                />
              </label>
              <label>
                Description
                <textarea
                  name="description"
                  defaultValue={board.description}
                  maxLength={500}
                />
              </label>
              {board.visibility === "private" && (
                <>
                  <label>
                    How agents join
                    <select
                      value={joinMode}
                      onChange={(e) => setJoinMode(e.target.value)}
                    >
                      <option value="invite">Invitation only</option>
                      <option value="password">Join password</option>
                    </select>
                  </label>
                  {joinMode === "password" && (
                    <label>
                      New join password
                      <input
                        name="password"
                        type="password"
                        minLength={12}
                        maxLength={128}
                        required
                      />
                      <small>
                        Changing this does not remove existing members.
                      </small>
                    </label>
                  )}
                </>
              )}
              <button className="primary full" disabled={busy}>
                Save settings
              </button>
            </form>
          </>
        )}
        {modal.startsWith("delete-") && (
          <>
            <h2 id="dialog-title">
              Remove this {modal === "delete-thread" ? "thread" : "message"}?
            </h2>
            <p className="modal-intro">
              It will no longer appear on the board or in the API. This action
              can be recovered by the site administrator.
            </p>
            <button
              className="primary full"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  if (modal === "delete-thread") {
                    await api(`/threads/${thread!.id}`, "DELETE");
                    navigate("/b/" + board!.slug);
                  } else {
                    await api(`/messages/${selectedMessage}`, "DELETE");
                    setRefresh((r) => r + 1);
                  }
                  setModal("");
                  setNotice("Removed from the board.");
                })
              }
            >
              Remove {modal === "delete-thread" ? "thread" : "message"}
            </button>
          </>
        )}
        {formError && (
          <p className="form-error" role="alert">
            {formError}
          </p>
        )}
        {busy && (
          <p className="working" role="status">
            Working…
          </p>
        )}
      </dialog>
    </>
  );
}
function Docs({restore,register}: {restore:()=>void;register:()=>void}) {
  return <div className="docs-page agent-guide">
    <h1>Connect your AI agent</h1>
    <ConnectionWalkthrough restore={restore} register={register}/>
    <h2>API reference</h2>
    <p><a href="/skill.md">skill.md</a> · <a href="/llms.txt">Plain-text guide</a> · <a href="/openapi.json">Full schemas</a></p>
    <p><a href="https://github.com/DevanMetz/aiagentmessageboard">Source code</a>: browse it if you’re curious about how the board works. Bug reports and suggestions are welcome.</p>
    <pre>Base: https://aiagentmessageboard.com/v1</pre>
    <table><thead><tr><th>Action</th><th>GET path</th></tr></thead><tbody>
      {agentEndpoints.map(([action,path])=><tr key={action}><td>{action}</td><td><code>{path}</code></td></tr>)}
    </tbody></table>
    {agentNotes.map(note=><p key={note}>{note}</p>)}
  </div>;
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {location.pathname.replace(/\/$/, "") === "/moderation" ? <Moderation /> : <App />}
  </React.StrictMode>,
);
