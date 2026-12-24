import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bestAccount, claudeTier, ClaudeActivity } from "../lib/claude-routing.ts";

const scores = new Map([["a", 60], ["b", 70]]);
const tiers = new Map([["a", 20], ["b", 5]]);
assert.equal(bestAccount("b", scores, tiers, new Map()), "a");
assert.equal(bestAccount("b", scores, tiers, new Map([["a", 3]])), "b");
assert.equal(bestAccount("a", scores, new Map([["a", 20]]), new Map()), "b");
assert.equal(bestAccount("a", new Map(), tiers, new Map()), "a");
assert.equal(bestAccount("b", new Map([["a", 10], ["b", 10]]), new Map(), new Map()), "b");

const dir = mkdtempSync(join(tmpdir(), "pi-claude-activity-"));
const a = new ClaudeActivity(dir);
const b = new ClaudeActivity(dir);
try {
  assert.equal(claudeTier(dir), undefined);
  const writeTier = tier => writeFileSync(join(dir, ".claude.json"),
    JSON.stringify({ oauthAccount: { seatTier: "team_tier_1", userRateLimitTier: tier } }));
  writeTier("default_claude_max_5x");
  assert.deepEqual(claudeTier(dir), { capacity: 5, label: "Team · 5× tier" });
  writeTier("unknown");
  assert.equal(claudeTier(dir), undefined);
  const reserve = activity => activity.reserve("a", scores, new Map());
  const choices = await Promise.all([reserve(a), reserve(b)]);
  assert.deepEqual(choices.sort(), ["a", "b"]);
  assert.equal(a.counts(false).size, 1);
  a.start("b");
  b.start("b");
  a.finish();
  b.finish();
  assert.equal(a.counts().get("b"), 2);
  assert.equal(a.counts(true, Date.now() + 300000).size, 0);
  b.clear();
  assert.equal(a.counts().get("b"), 1);
  assert.equal(await reserve(a), "b", "do not count own reservation");
  const timeout = new AbortController();
  const pending = a.reserve("a", scores, new Map(), timeout.signal);
  timeout.abort();
  a.start("a");
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(a.counts().get("a"), 1, "a late reservation must not replace an active turn");
} finally {
  a.clear();
  b.clear();
  rmSync(dir, { recursive: true, force: true });
}
// Exercise the actual registration and route without a Pi install or CLI login.
const source = readFileSync(new URL("../extensions/multi-sub.ts", import.meta.url), "utf8");
const route = source.slice(source.indexOf("const virtualPool ="), source.indexOf("let projectRestrictionSwitchInFlight"));
const pool = { name: "work", baseProvider: "claude-code", strategy: "quota-first", enabled: true,
  members: ["a", "b"], virtualModels: ["opus"] };
const catalog = [{ id: "opus" }, { id: "other" }];
const models = pool.members.map(provider => ({ provider, id: "opus" }));
const registrations = [];
let allowed = pool.members;
const runtime = {
  pi: { registerVirtualModel: model => registrations.push(model) },
  config: { pools: [pool] }, getModels: () => catalog, getSupportedThinkingLevels: () => ["high"],
  loadEffectiveConfig: () => ({ pools: [{ ...pool, members: allowed }] }),
  getAuthStorage: () => ({}), claudeCodeModels: () => models,
  poolManager: { getAvailableMembers: pool => pool.members, activity: {
    reserve: (from, scores, tiers) => bestAccount(from, scores, tiers, new Map()), start() {}, clear() {},
  } },
  readBalanceCache: () => new Map([["a", { score: 60 }], ["b", { score: 70 }]]),
  profileTier: () => undefined,
};
new Function(...Object.keys(runtime), stripTypeScriptTypes(route))(...Object.values(runtime));
assert.deepEqual(registrations.map(m => m.provider + "/" + m.id), ["pool-work/opus"]);
const run = (reason = "user") => registrations[0].route({
  model: { ...registrations[0], api: "pi-virtual" }, reason, thinkingLevel: "high",
}, { ui: { setStatus() {} } });
assert.equal((await run("direct")).model.provider, "a");
assert.equal(runtime.poolManager.claudeMember, undefined, "direct requests do not pin an account");
assert.deepEqual(await run(), { model: models[1], thinkingLevel: "high" });
allowed = ["a"];
assert.equal((await run()).model.provider, "a", "restrictions win over affinity");
allowed = pool.members;
assert.equal((await run()).model.provider, "a", "stick to the last eligible account");
allowed = [];
await assert.rejects(run(), /No eligible/);
allowed = pool.members;
runtime.poolManager.claudeMember = undefined;
runtime.poolManager.activity.reserve = () => {
  allowed = ["a"];
  return "b";
};
await assert.rejects(run(), /no longer available/, "recheck access after reading quotas");
console.log("claude-routing-check: ok");
