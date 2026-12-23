import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const source = readFileSync(new URL("../extensions/multi-sub.ts", import.meta.url), "utf8");
function extract(start, end) {
  const from = source.indexOf(`function ${start}(`);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `missing ${start}`);
  return stripTypeScriptTypes(source.slice(from, to), { mode: "strip" });
}
const code = extract("subscriptionModelCompat", "function cloneModels(")
  + extract("cloneModels", "/**\n * Read the base provider")
  + extract("liveSubscriptionModels", "// Ordinary choices");
const model = { id: "gpt-6.2-astra", name: "GPT", compat: {
  supportsMidConvoEffort: true, supportsExplicitPromptCacheMode: true,
  supportsMaxOutputTokens: true, supportsDeveloperRole: true,
} };
const entry = { provider: "openai", index: 2 };
const catalog = [{ model }];
const { cloneModels, liveSubscriptionModels } = new Function(
  "getModels", "subscriptionCatalog", "subModelName", "mirroredCatalogs", `${code}\nreturn { cloneModels, liveSubscriptionModels };`,
)(() => [model], () => catalog, (_entry, name) => name, new Map());
for (const item of [cloneModels("openai", 2, entry)[0], liveSubscriptionModels(entry, "openai-2")[0]]) {
  assert.equal(item.compat.supportsMidConvoEffort, false);
  assert.equal(item.compat.supportsExplicitPromptCacheMode, false);
  assert.equal(item.compat.supportsMaxOutputTokens, false);
  assert.equal(item.compat.supportsDeveloperRole, true);
}
assert.equal(liveSubscriptionModels({ ...entry, provider: "anthropic" }, "anthropic-2")[0].compat.supportsMidConvoEffort, true);
assert.equal(model.compat.supportsMidConvoEffort, true);
console.log("secondary ChatGPT compatibility checks passed");
