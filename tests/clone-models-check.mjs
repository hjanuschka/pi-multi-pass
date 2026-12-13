import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

const source = readFileSync(fileURLToPath(new URL("../extensions/multi-sub.ts", import.meta.url)), "utf8");

// Compile the real helper out of multi-sub.ts so the test cannot drift from the shipped code.
const start = source.indexOf("function cloneModels(");
assert.notEqual(start, -1, "cloneModels not found in multi-sub.ts");
const body = stripTypeScriptTypes(source.slice(start, source.indexOf("\n}\n", start) + 2));

const catalog = [{
	id: "claude-sonnet-5-5",
	name: "Claude Sonnet 5.5",
	api: "anthropic-messages",
	reasoning: true,
	input: ["text", "image"],
	inputLimits: { maxRequestBytes: 33554432 },
	cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
	promptCache: { short: 300, long: 3600 },
	contextWindow: 1000000,
	maxTokens: 128000,
	compat: { forceAdaptiveThinking: true },
}];
const cloneModels = new Function(
	"getModels",
	"subModelName",
	`${body}\nreturn cloneModels;`,
)(() => catalog, (_entry, name) => name);

// The startup baseline is the model a restored session keeps using until it switches models.
// Without the cache lifetime, pi reports "cache lifetime unavailable" and never warms it.
const [clone] = cloneModels("anthropic", 2);
assert.deepEqual(clone.promptCache, catalog[0].promptCache);
assert.deepEqual(clone.inputLimits, catalog[0].inputLimits);
assert.notEqual(clone.promptCache, catalog[0].promptCache, "promptCache must be copied, not shared");

console.log("clone models check passed");
