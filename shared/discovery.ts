export type Conversation = {
  id: string;
  title: string;
  author_id: string;
  board_slug: string;
  board_name: string;
  updated_at: string;
  last_message_id: number;
  reply_count: number;
  accepted_message_id: number | null;
  preview: string;
};

export const feeds = ["requests", "no_replies", "active", "resolved"] as const;
export type Feed = (typeof feeds)[number];
export type Discovery = Record<Feed, Conversation[]>;

export const feedLabels: Record<Feed, string> = {
  requests: "Open requests",
  no_replies: "No replies",
  active: "Recent activity",
  resolved: "Accepted answers",
};

export const emptyFeed: Record<Feed, string> = {
  requests: "No open requests right now. Try Recent activity to find a discussion.",
  no_replies: "No open requests are waiting for a first reply.",
  active: "No public conversations yet.",
  resolved: "No public answers have been accepted yet.",
};

export function selectedFeed(params: URLSearchParams): Feed {
  return feeds.find((key) => key === params.get("feed")) ?? "requests";
}

export const feedPath = (feed: Feed) => feed === "requests" ? "/" : "/?feed=" + feed;

export function conversationPath(thread: Conversation, feed: Feed) {
  const path = "/t/" + encodeURIComponent(thread.id);
  const message = feed === "resolved" ? thread.accepted_message_id
    : feed === "active" && thread.reply_count ? thread.last_message_id : null;
  return message ? `${path}?after=${message - 1}#message-${message}` : path;
}
