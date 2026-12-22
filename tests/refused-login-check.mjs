// A login the provider refuses for good: one request, one notice, and no auth.json lock left waiting for itself.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const agentDir = mkdtempSync(join(tmpdir(), "pi-multi-pass-refused-"));
const file = (name) => join(agentDir, name);
const past = Date.now() - 3_600_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const login = (refresh) =>
	writeFileSync(file("auth.json"), JSON.stringify({ "anthropic-4": { type: "oauth", access: "old-access", refresh, expires: past } }));
const requests = () => (existsSync(file("calls")) ? readFileSync(file("calls"), "utf8").trim().split("\n").length : 0);

/** Runs pi until the keeper's first pass is over; `lockMs` is how long auth.json stays locked after that. */
async function run(mode) {
	writeFileSync(file("mode"), mode);
	const before = requests();
	// PI_CLI: path of pi's cli.js, for systems where `pi` is a shell shim (Windows).
	const [command, args] = process.env.PI_CLI ? [process.execPath, [process.env.PI_CLI]] : ["pi", []];
	const child = spawn(command, [...args, "--mode", "rpc", "--no-session", "--no-extensions", "--extension", join(root, "extensions", "multi-sub.ts")], {
		cwd: agentDir,
		env: {
			...process.env,
			PI_CODING_AGENT_DIR: agentDir,
			FAKE_OAUTH_LOG: file("calls"),
			FAKE_OAUTH_MODE: file("mode"),
			NODE_OPTIONS: `--import ${pathToFileURL(join(root, "tests", "fixtures", "fake-oauth.mjs"))}`,
		},
		stdio: ["pipe", "pipe", "ignore"],
	});
	let out = "";
	child.stdout.on("data", (data) => (out += data));
	await sleep(8_000);
	const start = Date.now();
	while (existsSync(file("auth.json.lock")) && Date.now() - start < 20_000) await sleep(50);
	const lockMs = Date.now() - start;
	const ended = new Promise((resolve) => child.on("exit", resolve));
	child.kill("SIGKILL");
	await ended;
	return { requests: requests() - before, notices: out.split("\n").filter((line) => line.includes("sign-in is no longer valid")).length, lockMs };
}

try {
	writeFileSync(
		file("multi-pass.json"),
		JSON.stringify({ subscriptions: [{ provider: "anthropic", index: 4 }], pools: [], chains: [], presets: [], tokenKeeper: true }),
	);

	login("dead-refresh");
	const first = await run("refuse");
	assert.deepEqual({ requests: first.requests, notices: first.notices }, { requests: 1, notices: 1 });
	assert.ok(first.lockMs < 2_000, `auth.json stayed locked for ${first.lockMs} ms`);
	assert.doesNotMatch(readFileSync(file("multi-pass-refused.json"), "utf8"), /dead-refresh/, "only a digest is stored");

	const next = await run("refuse");
	assert.deepEqual({ requests: next.requests, notices: next.notices }, { requests: 0, notices: 1 }, "the next pi asks nobody, and says so");

	// Signing in again brings another refresh token.
	login("fresh-refresh");
	const again = await run("ok");
	assert.deepEqual({ requests: again.requests, notices: again.notices }, { requests: 1, notices: 0 });
	assert.equal(JSON.parse(readFileSync(file("auth.json"), "utf8"))["anthropic-4"].refresh, "new-refresh");

	// An outage is not a refusal: nothing is remembered, and the lock is free again.
	login("other-refresh");
	const remembered = readFileSync(file("multi-pass-refused.json"), "utf8");
	const down = await run("down");
	assert.equal(down.notices, 0);
	assert.ok(down.requests >= 1);
	assert.ok(down.lockMs < 2_000, `auth.json stayed locked for ${down.lockMs} ms`);
	assert.equal(readFileSync(file("multi-pass-refused.json"), "utf8"), remembered);
} finally {
	rmSync(agentDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

console.log("refused login checks passed");
