// Preload for pi: answers Anthropic's token endpoint locally and refuses every other request.
import { appendFileSync, readFileSync } from "node:fs";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fake = async (input) => {
	const url = String(input?.url ?? input);
	if (!url.includes("/v1/oauth/token")) throw new TypeError("fetch failed: blocked by the test");
	const mode = readFileSync(process.env.FAKE_OAUTH_MODE, "utf8").trim();
	appendFileSync(process.env.FAKE_OAUTH_LOG, `${mode}\n`);
	if (mode === "ok") return json(200, { access_token: "new-access", refresh_token: "new-refresh", expires_in: 28800 });
	if (mode === "down") return json(503, { error: "overloaded" });
	return json(400, { error: "invalid_grant", error_description: "Refresh token not found or invalid" });
};
// pi replaces globalThis.fetch at startup: keep this one.
Object.defineProperty(globalThis, "fetch", { get: () => fake, set: () => {}, configurable: false });
