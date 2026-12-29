import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { claudeEnvironment } from "../lib/claude-usage.ts";

// Exercise the actual command and picker paths without Pi or a real CLI login.
const source = readFileSync(new URL("../extensions/multi-sub.ts", import.meta.url), "utf8");
const handlers = source.slice(source.indexOf("function registeredClaudeProfiles("), source.indexOf("// /pool command handlers"));
const command = source.slice(source.indexOf('pi.registerCommand("subs",'), source.indexOf('pi.registerCommand("pool",'));
const work = "claude-code-work";
const dir = join(tmpdir(), "profile with spaces");
const settings = {
  PI_CLAUDE_CODE_CONFIG_DIR: dir, PI_CLAUDE_CODE_COMMAND: "test-cli",
  CLAUDE_CONFIG_DIR: "wrong", CLAUDE_CODE_OAUTH_TOKEN: "wrong", ANTHROPIC_API_KEY: "wrong",
  ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_BASE_URL: "",
};
let subs, selected, notice, items, allowed = [work, "claude-code-fake"];
let loggedIn = false, confirmed = false, running = true, exit = 0;
const calls = [], invalidated = [], refreshes = [];
const ctx = {
  cwd: ".", mode: "tui", isIdle: () => true,
  modelRegistry: {
    getRegisteredProviderIds: () => ["claude-code", work, "claude-code-other", "claude-code-fake"],
    getRegisteredNativeProvider: id => ({ baseUrl: id.endsWith("fake") ? "https://example.org" : "process://claude-code" }),
    getProviderAuth: async () => ({ auth: { apiKey: "external-process" }, env: settings }),
    refresh: async options => { refreshes.push(options.providers); return { errors: new Map() }; },
  },
  ui: {
    confirm: async () => confirmed,
    notify: message => { notice = message; },
    custom: async factory => {
      let code;
      const tui = { stop() { running = false; }, start() { running = true; }, requestRender() {} };
      await factory(tui, null, null, result => { code = result; });
      assert.ok(running);
      return code;
    },
  },
};
const runtime = {
  pi: { registerCommand: (_, config) => { subs = config; } }, poolManager: {}, SUPPORTED_PROVIDERS: [],
  normalizeSwitchAllowedProviderNames: () => allowed,
  loadGlobalConfig: () => ({ subscriptions: [] }), parseEnvConfig: () => [],
  normalizeEntries: entries => entries, mergeConfigs: () => [],
  getAuthStorage: () => ({ hasAuth: id => id === work && loggedIn }),
  claudeCodeProfiles: () => loggedIn ? [work] : [],
  showWrappedSelect: async (_, options) => { items = options.items; return selected; },
  writeBalanceCache: entries => invalidated.push(...entries),
  Container: class {}, claudeEnvironment, tmpdir, isAbsolute, ctx,
  spawn(command, args, options) {
    calls.push([command, args, options, running]);
    const child = new EventEmitter();
    if (exit === 0) loggedIn = args[1] === "login";
    queueMicrotask(() => child.emit("close", exit));
    return child;
  },
};
new Function(...Object.keys(runtime), stripTypeScriptTypes(handlers +
  "\nconst authProfiles = () => registeredClaudeProfiles(ctx);\n" + command))(...Object.values(runtime));
const run = args => subs.handler(args, ctx);
assert.deepEqual(subs.getArgumentCompletions("login w").map(c => c.value), ["login " + work]);
await run("status");
assert.match(items[0].label, /claude-code-work .*not logged in/);
assert.deepEqual(refreshes, [[work]]);
await run("login");
assert.deepEqual(items.map(item => item.value), [work]);
await run("login other");
await run("login fake");
await run("login work extra");
settings.PI_CLAUDE_CODE_CONFIG_DIR = "relative";
await run("login work");
assert.equal(calls.length, 0);
settings.PI_CLAUDE_CODE_CONFIG_DIR = dir;
selected = work;
await run("login");
assert.match(notice, /Signed in/);
const [cli, args, { env, stdio }, wasRunning] = calls[0];
assert.equal(cli, "test-cli");
assert.deepEqual(args, ["auth", "login", "--claudeai"]);
assert.equal(wasRunning, false);
assert.equal(stdio, "inherit");
assert.equal(env.CLAUDE_CONFIG_DIR, dir);
assert.ok(!env.ANTHROPIC_API_KEY && !env.CLAUDE_CODE_OAUTH_TOKEN);
await run("logout work");
assert.equal(calls.length, 1);
confirmed = true;
await run("logout");
assert.deepEqual(calls[1][1], ["auth", "logout"]);
assert.match(notice, /Signed out/);
exit = null;
await run("login " + work);
assert.match(notice, /cancelled/);
assert.deepEqual(invalidated, [[work, undefined], [work, undefined]]);
assert.deepEqual(refreshes, [[work], [work], [work]]);
selected = "claude-code";
await run("add");
assert.match(notice, /reload/);
selected = work;
await run("remove");
assert.match(notice, /reload/);
allowed = ["claude-code"];
assert.equal(subs.getArgumentCompletions("login w"), null);
await run("login work");
assert.equal(calls.length, 3);
settings.CLAUDE_CODE_OAUTH_TOKEN = "";
await run("login claude-code");
assert.equal(calls.length, 4);
assert.equal(calls[3][2].env.CLAUDE_CONFIG_DIR, dir);
console.log("claude-subs-check: ok");
