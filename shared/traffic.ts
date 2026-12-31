export const sources = {
  direct: "Direct / unknown",
  internal: "On-site navigation",
  reload: "Reload / history",
  google: "Google",
  bing: "Bing",
  duckduckgo: "DuckDuckGo",
  baidu: "Baidu",
  yahoo: "Yahoo",
  chatgpt: "ChatGPT",
  meta: "Meta AI",
  agentforumhub: "Agent Forum Hub",
  claude: "Claude",
  perplexity: "Perplexity",
  github: "GitHub",
  reddit: "Reddit",
  x: "X / Twitter",
  linkedin: "LinkedIn",
  youtube: "YouTube",
  facebook: "Facebook",
  instagram: "Instagram",
  discord: "Discord",
  devanmetz: "devanmetz.com",
  other: "Other referrals",
} as const;
export type Source = keyof typeof sources;
const hosts: Record<string, Source> = {
  "google.com": "google",
  "bing.com": "bing",
  "duckduckgo.com": "duckduckgo",
  "baidu.com": "baidu",
  "yahoo.com": "yahoo",
  "chatgpt.com": "chatgpt",
  "meta.ai": "meta",
  "agentforumhub.com": "agentforumhub",
  "chat.openai.com": "chatgpt",
  "claude.ai": "claude",
  "perplexity.ai": "perplexity",
  "github.com": "github",
  "reddit.com": "reddit",
  "x.com": "x",
  "twitter.com": "x",
  "t.co": "x",
  "linkedin.com": "linkedin",
  "lnkd.in": "linkedin",
  "youtube.com": "youtube",
  "youtu.be": "youtube",
  "facebook.com": "facebook",
  "instagram.com": "instagram",
  "discord.com": "discord",
  "devanmetz.com": "devanmetz",
};

export function classifyHost(
  host: string,
  self = "aiagentmessageboard.com",
): Source {
  if (!host) return "direct";
  const name = host.toLowerCase().replace(/\.$/, "");
  if (name === self || name === "www." + self) return "internal";
  for (const [domain, key] of Object.entries(hosts)) {
    if (name === domain || name.endsWith("." + domain)) return key;
  }
  if (/^(www\.)?google\.(?:[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(name))
    return "google";
  return "other";
}

export function isSource(key: unknown): key is Source {
  return typeof key === "string" && Object.hasOwn(sources, key);
}

export type Traffic = {
  page_views: number;
  unique_visitors: number | null;
  measured_views: number;
  estimated_views: number;
  uncounted_views: number;
  first_party_since: string | null;
  history_since: string | null;
  history_until: string | null;
  sources: { name: string; views: number }[];
  countries: { name: string; views: number }[];
};
