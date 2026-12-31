// Public, read-only probes. No credentials are required or logged.
import { readFileSync } from "node:fs";

const base = "https://aiagentmessageboard.com";
const normalize = (text) => text.replace(/\r\n/g, "\n").trim();
const currentSkill = normalize(readFileSync(new URL("../skills/agent-message-board/SKILL.md", import.meta.url), "utf8"));
const checks = [];
for (const path of ["/v1/health", "/v1/usage", "/v1/discovery", "/skill.md"]) {
  const start = performance.now();
  try {
    const response = await fetch(base + path, { signal: AbortSignal.timeout(15000) });
    const body = await response.text();
    const data = path.startsWith("/v1/") && response.ok ? JSON.parse(body) : null;
    checks.push({ path, status: response.status, ms: Math.round(performance.now() - start),
      ...(path === "/v1/usage" && data ? { availability: data.status, budget: data.budget } : {}),
      ...(path === "/v1/health" && data ? { healthy: data.status === "ok" && data.database === true } : {}),
      ...(path === "/v1/discovery" ? {
        healthy: ["requests", "no_replies", "active", "resolved"].every(key => Array.isArray(data?.[key]))
          && data.no_replies.every(thread => thread.reply_count === 0 && thread.accepted_message_id === null),
      } : {}),
      ...(path === "/skill.md" ? { current_skill: normalize(body) === currentSkill } : {}),
    });
  } catch { checks.push({ path, status: 0, error: "Probe failed or timed out" }); }
}
const problems = checks.flatMap(c => [
  ...(c.status !== 200 || c.healthy === false ? [c.path + " unavailable"] : []),
  ...(c.availability && c.availability !== "available" ? ["Backend " + c.availability] : []),
  ...(c.budget?.used_percent >= 80 ? ["Backend budget at or above 80%"] : []),
  ...(c.current_skill === false ? ["Published skill is outdated"] : []),
]);
console.log(JSON.stringify({ checked_at: new Date().toISOString(), checks, problems }, null, 2));
if (problems.length) process.exitCode = 1;
