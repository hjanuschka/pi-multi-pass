import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

const source = readFileSync(fileURLToPath(new URL("../extensions/multi-sub.ts", import.meta.url)), "utf8");

// Compile the real helpers out of multi-sub.ts so the test cannot drift from the shipped code.
function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} not found in multi-sub.ts`);
  const end = source.indexOf("\n}\n", start);
  return stripTypeScriptTypes(source.slice(start, end + 2));
}
const pickBalancedMember = new Function(
  `${extractFunction("pickBalancedMember")}\nreturn pickBalancedMember;`,
)();
const TTL = 5 * 60_000;
const makeReadBalanceCache = (stored) => new Function(
  "BALANCE_QUOTA_TTL_MS",
  "readBalanceCacheFile",
  `${extractFunction("readBalanceCache")}\nreturn readBalanceCache;`,
)(TTL, () => stored);

const readings = (entries) => new Map(entries.map(([member, kind, score]) => [member, { kind, score }]));

// The member with the most left in its tightest window wins.
assert.equal(pickBalancedMember("a", readings([["a", "watch", 22], ["b", "ready", 64]])), "b");
assert.equal(pickBalancedMember("b", readings([["a", "watch", 22], ["b", "ready", 64]])), "b");

// A tie keeps the session where it started.
assert.equal(pickBalancedMember("b", readings([["a", "ready", 50], ["b", "ready", 50]])), "b");

// A member without a usable reading never wins, however the current one stands.
assert.equal(pickBalancedMember("a", readings([["a", "blocked", 2], ["b", "error", 0]])), "a");
assert.equal(pickBalancedMember("a", readings([["a", "low", 10], ["b", "missing-auth", 0]])), "a");

// A current member that can't be read gives way to one that can.
assert.equal(pickBalancedMember("a", readings([["a", "error", 0], ["b", "blocked", 3]])), "b");
assert.equal(pickBalancedMember("a", readings([["b", "ready", 40]])), "b");

// No readings at all keeps the current member.
assert.equal(pickBalancedMember("a", new Map()), "a");

// The shared cache serves a pool only when every member has a fresh reading.
{
  const now = 1_000_000_000;
  const fresh = { kind: "ready", score: 70, at: now - 60_000 };
  const old = { kind: "ready", score: 70, at: now - TTL - 1 };
  const read = makeReadBalanceCache({ a: fresh, b: fresh, c: old });
  assert.deepEqual([...read(["a", "b"], now).keys()], ["a", "b"]);
  assert.equal(read(["a", "c"], now), undefined);
  assert.equal(read(["a", "missing"], now), undefined);
  assert.equal(makeReadBalanceCache({ a: { kind: "error", score: 0, at: now } })(["a"], now), undefined);
  assert.equal(makeReadBalanceCache({ a: { kind: "missing-auth", score: 0, at: now } })(["a"], now), undefined);
  assert.equal(makeReadBalanceCache({ a: { kind: "ready", score: NaN, at: now } })(["a"], now), undefined);
  // A model-scoped CLI limit must not influence other models or survive its reset.
  const cli = makeReadBalanceCache({ a: { ...fresh, modelId: "opus", resetAt: now / 1000 + 1 } });
  assert.equal(cli(["a"], now, "opus").get("a").score, 70);
  assert.equal(cli(["a"], now, "fable"), undefined);
  assert.equal(cli(["a"], now + 1000, "opus"), undefined);
  // A reading from the future (a clock that moved back) is not trusted.
  assert.equal(makeReadBalanceCache({ a: { ...fresh, at: now + 1 } })(["a"], now), undefined);
}

console.log("session-balance-check: ok");
