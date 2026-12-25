import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

const source = readFileSync(fileURLToPath(new URL("../extensions/multi-sub.ts", import.meta.url)), "utf8");
const extract = (name, prefix = "") => {
	const start = source.indexOf(`function ${name}(`);
	assert.notEqual(start, -1, `${name} not found in multi-sub.ts`);
	return stripTypeScriptTypes(prefix + source.slice(start, source.indexOf("\n}\n", start) + 2));
};

const groupByProvider = new Function(
	"SUPPORTED_PROVIDERS",
	"PROVIDER_TEMPLATES",
	`${extract("subProviderName")}\n${extract("groupByProvider")}\nreturn groupByProvider;`,
)(["anthropic", "openai-codex", "github-copilot"], {
	anthropic: { displayName: "Anthropic (Claude Pro/Max)" },
	"openai-codex": { displayName: "ChatGPT Plus/Pro (Codex, legacy)" },
	"github-copilot": { displayName: "GitHub Copilot" },
});

const entries = [
	{ provider: "openai-codex", index: 3 },
	{ provider: "anthropic", index: 10 },
	{ provider: "anthropic", index: 2 },
	{ provider: "removed-provider", index: 2 },
];
const items = ["builtin:anthropic", "openai-codex-3", "anthropic-10", "anthropic-2", "removed-provider-2"]
	.map((value) => ({ value }));
const shown = groupByProvider(entries, items)
	.filter((section) => section.items.length > 0)
	.map((section) => [section.heading, section.items.map((item) => item.value)]);

assert.deepEqual(shown, [
	// The built-in login leads, then the numbers in order (10 after 2).
	["Anthropic (Claude Pro/Max)", ["builtin:anthropic", "anthropic-2", "anthropic-10"]],
	// A provider without a built-in login still gets its section.
	["ChatGPT Plus/Pro (Codex, legacy)", ["openai-codex-3"]],
	// An account of a provider this version does not know stays reachable.
	["removed-provider", ["removed-provider-2"]],
]);
assert.deepEqual(entries.map((entry) => entry.index), [3, 10, 2, 2], "the config order must not change");

// Open the row under the cursor twice, then close: which accounts were opened?
const openTwice = async (activeProvider) => {
	const opened = [];
	const keys = ["enter", "enter", "escape"];
	const deps = {
		SUPPORTED_PROVIDERS: ["anthropic", "openai-codex"],
		PROVIDER_TEMPLATES: {},
		STATUS_BAR_GLYPHS: {},
		providersRequiringReauthentication: new Set(),
		parseEnvConfig: () => [],
		mergeConfigs: (config) => config.subscriptions,
		normalizeEntries: (list) => list,
		getAuthStorage: () => ({ hasAuth: (name) => name !== "anthropic" }),
		resolveAccountEmails: async () => {},
		getStoredAccountEmail: () => undefined,
		normalizeSwitchAllowedProviderNames: () => undefined,
		claudeCodeProfiles: () => [],
		getSubscriptionSource: () => "config",
		showBuiltinProviderInfo: async (_ctx, provider) => opened.push(`builtin:${provider}`),
		showSubscriptionActions: async (_pi, _ctx, _config, entry) => opened.push(`${entry.provider}-${entry.index}`),
		DynamicBorder: class {},
		keyHint: () => "",
		visibleWidth: (text) => text.length,
		Key: { up: "up", down: "down", enter: "enter", return: "return", escape: "escape" },
		matchesKey: (data, key) => data === key,
	};
	const handleSubsList = new Function(
		...Object.keys(deps),
		`${extract("subProviderName")}\n${extract("groupByProvider")}\n${extract("showSubsDashboard", "async ")}\n${extract("handleSubsList", "async ")}\nreturn handleSubsList;`,
	)(...Object.values(deps));
	const custom = (build) => new Promise((done) => build({ requestRender() {} }, {}, {}, done).handleInput(keys.shift()));
	await handleSubsList({}, { hasUI: true, ui: { custom }, model: { provider: activeProvider } }, { subscriptions: entries }, {});
	return opened;
};
// The cursor starts on the active account and returns to the row that was opened.
assert.deepEqual(await openTwice("anthropic-10"), ["anthropic-10", "anthropic-10"]);
// Also for an active built-in login below another provider's extra accounts.
assert.deepEqual(await openTwice("openai-codex"), ["builtin:openai-codex", "builtin:openai-codex"]);

console.log("subs list check passed");
