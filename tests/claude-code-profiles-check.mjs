import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const source = readFileSync(new URL("../extensions/multi-sub.ts", import.meta.url), "utf8");

// Exercise the shipped helpers without a Pi installation or any credentials.
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, name);
  return stripTypeScriptTypes(source.slice(start, source.indexOf("\n}\n", start) + 2));
}
const names = [
  "claudeCodeModels", "claudeCodeProfiles", "findSelectableModelForProvider",
  "getAllProvidersForBase", "getModelsForPool", "classifyPoolMemberSkip", "isRateLimitError",
];
const patterns = source.slice(source.indexOf("const RATE_LIMIT_PATTERNS"), source.indexOf("const TERMINAL_OAUTH_REFRESH_PATTERNS"));
const helpers = new Function("getAuthStorage", [
  patterns, ...names.map(extract), `return { ${names.join(", ")} };`,
].join("\n"))(() => auth);

const api = "claude-code-stream-json";
const models = [
  { api, provider: "claude-code", id: "opus" },
  { api, provider: "claude-code-work", id: "sonnet" },
  { api, provider: "claude-code-work", id: "opus" },
  { api, provider: "claude-code-key", id: "sonnet" },
  { api: "anthropic-messages", provider: "claude-code-lookalike", id: "opus" },
];
const ctx = { modelRegistry: {
  getAvailable: () => models,
  isUsingOAuth: (model) => model.provider !== "claude-code-key",
  find: (provider, id) => models.find((m) => m.provider === provider && m.id === id),
} };
const auth = { hasAuth: (provider) => models.some((m) => m.provider === provider) };
const work = "claude-code-work";
assert.deepEqual(helpers.getAllProvidersForBase(ctx, "claude-code", []), ["claude-code", work]);
assert.deepEqual(helpers.getModelsForPool({ baseProvider: "claude-code", members: ["claude-code"] }, ctx), ["opus"]);
assert.equal(helpers.findSelectableModelForProvider(ctx, work, "opus"), models[2]);
assert.equal(helpers.findSelectableModelForProvider(ctx, work, "missing"), models[1]);
assert.equal(helpers.classifyPoolMemberSkip("cli", work, auth, false, ctx, "opus"), null);
assert.equal(helpers.classifyPoolMemberSkip("cli", "claude-code", auth, false, ctx, "sonnet").reason, "unavailable-model");
assert.equal(helpers.classifyPoolMemberSkip("cli", "claude-code-key", auth, false, ctx, "sonnet").reason, "unavailable-model");
assert.equal(helpers.isRateLimitError("429 rate limit exceeded"), true);
assert.equal(helpers.isRateLimitError("Claude Code billing: request charged to usage credits (rate limit status allowed)"), false);
console.log("claude-code-profiles-check: ok");
