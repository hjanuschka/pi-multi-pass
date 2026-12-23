import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

const source = readFileSync(fileURLToPath(new URL("../extensions/multi-sub.ts", import.meta.url)), "utf8");

const compatStart = source.indexOf("function subscriptionModelCompat(");
const compat = stripTypeScriptTypes(source.slice(compatStart, source.indexOf("\n}\n", compatStart) + 2));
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
	`${compat}\n${body}\nreturn cloneModels;`,
)(() => catalog, (_entry, name) => name);

const [clone] = cloneModels("anthropic", 2);
assert.deepEqual(clone.promptCache, catalog[0].promptCache);
assert.deepEqual(clone.inputLimits, catalog[0].inputLimits);
assert.notEqual(clone.promptCache, catalog[0].promptCache, "promptCache must be copied, not shared");

console.log("clone models check passed");
