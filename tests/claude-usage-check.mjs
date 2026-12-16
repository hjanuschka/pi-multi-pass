import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { readClaudeUsage } from "../lib/claude-usage.ts";

const source = readFileSync(new URL("../extensions/multi-sub.ts", import.meta.url), "utf8");
const functions = [
  "getRecord", "formatRemainingPercent", "formatResetLong", "parseIsoTimestampSeconds",
  "normalizeAnthropicUsageWindow", "parseAnthropicUsageSnapshot", "classifyAnthropicQuotaKind",
].map(name => {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, name);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
});
const checker = source.slice(source.indexOf("const claudeCodeQuotaChecker:"), source.indexOf("const PROVIDER_QUOTA_CHECKERS:"));
const { check } = new Function(stripTypeScriptTypes([...functions, checker].join("\n")) + "\nreturn claudeCodeQuotaChecker;")();

const resets_at = new Date(Date.now() + 3600000).toISOString();
const limits = {
  five_hour: { utilization: 40, resets_at },
  seven_day: { utilization: 60, resets_at },
  limits: [{ kind: "weekly_scoped", scope: { model: { display_name: "Fable" } }, percent: 99, resets_at }],
};
const account = { claudeUsage: async () => ({ rate_limits: limits, subscription_type: "team" }) };
const opus = await check({ ...account, modelId: "claude-opus-5-5" });
assert.equal(opus.score, 40);
assert.equal(opus.planType, "team");
assert.equal((await check({ ...account, modelId: "claude-fable-5-1" })).score, 1);
assert.equal((await check(account)).windows.length, 3);
limits.five_hour.resets_at = new Date(0).toISOString();
assert.equal((await check(account)).kind, "error");
const unavailable = await check({ claudeUsage: async () => { throw new Error("private diagnostic"); } });
assert.equal(unavailable.kind, "error");
assert.doesNotMatch(JSON.stringify(unavailable), /private diagnostic/);
await assert.rejects(readClaudeUsage("claude-code-work", {}), /profile directory/);
if (process.platform !== "win32") {
  const dir = mkdtempSync(join(tmpdir(), "multi-pass-usage-"));
  try {
    const cli = join(dir, "test cli.mjs");
    writeFileSync(cli, `#!/usr/bin/env node
import assert from "node:assert/strict";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const frame = JSON.parse(input);
assert.equal(frame.type, "control_request");
assert.deepEqual(frame.request, { subtype: "get_usage" });
assert.equal(process.env.CLAUDE_CONFIG_DIR, process.env.PI_CLAUDE_CODE_CONFIG_DIR);
assert.ok(!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY);
console.log(JSON.stringify({ type: "control_response", response: {
  request_id: frame.request_id, subtype: "success", response: { rate_limits_available: true }
}}));
`, { mode: 0o700 });
    assert.deepEqual(await readClaudeUsage("claude-code-work", {
      PI_CLAUDE_CODE_COMMAND: cli, PI_CLAUDE_CODE_CONFIG_DIR: dir,
      CLAUDE_CONFIG_DIR: "wrong", CLAUDE_CODE_OAUTH_TOKEN: "wrong", ANTHROPIC_API_KEY: "wrong",
    }), { rate_limits_available: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log("claude-usage-check: ok");
