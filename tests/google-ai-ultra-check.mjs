import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const agentDir = mkdtempSync(join(tmpdir(), "pi-multi-pass-ultra-"));

try {
	writeFileSync(
		join(agentDir, "multi-pass.json"),
		JSON.stringify({
			subscriptions: [{ provider: "google-ai-ultra", index: 2, label: "secondary" }],
			pools: [
				{
					name: "ultra-pool",
					baseProvider: "google-ai-ultra",
					members: ["google-ai-ultra", "google-ai-ultra-2"],
					enabled: true,
				},
			],
			chains: [],
			presets: [],
		}),
	);

	// 1. End-to-end OAuth login, DPoP refresh, and google-interactions Bearer request in isolated --agent-dir
	const child = spawn(
		"pi",
		[
			"--agent-dir",
			agentDir,
			"--mode",
			"rpc",
			"--offline",
			"--no-extensions",
			"--no-skills",
			"--no-prompt-templates",
			"--no-context-files",
			"--extension",
			join(root, "tests", "fixtures", "google-ai-ultra.ts"),
		],
		{ cwd: root, env: { ...process.env } },
	);

	let stdout = "";
	let stderr = "";
	const status = await new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			child.kill();
			reject(new Error(stdout + stderr));
		}, 45_000);
		child.on("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		let started = false;
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
			if (process.env.DEBUG_ULTRA_TEST) process.stderr.write(chunk);
			if (!started && stdout.includes('"id":"ready"')) {
				started = true;
				child.stdin.write('{"id":"check","type":"prompt","message":"/check-google-ai-ultra"}\n');
			}
			if (
				/Google AI Ultra secondary account checks passed|Google AI Ultra check failed:|"success":false|"type":"extension_error"/.test(
					stdout,
				)
			) {
				child.stdin.end();
			}
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
			if (process.env.DEBUG_ULTRA_TEST) process.stderr.write(chunk);
			if (stderr.includes("Google AI Ultra check failed:")) child.stdin.end();
		});
		child.on("exit", (code) => {
			clearTimeout(timer);
			resolve(code);
		});
		child.stdin.write('{"id":"ready","type":"get_state"}\n');
	});

	assert.equal(status, 0, stderr);
	assert.doesNotMatch(stdout, /"type":"extension_error"/, stdout);
	assert.match(stdout, /Google AI Ultra secondary account checks passed/, stdout + stderr);

	// 2. Verify cold-start ModelRuntime fallback path before session_start (liveModelRegistry still unset)
	const savedAuth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
	assert.equal(savedAuth["google-ai-ultra-2"]?.access, "ultra2-refreshed-access");
	assert.equal(savedAuth["google-ai-ultra-2"]?.dpopKey?.crv, "P-256");

	const coldDir = mkdtempSync(join(tmpdir(), "pi-multi-pass-ultra-cold-"));
	try {
		writeFileSync(
			join(coldDir, "multi-pass.json"),
			JSON.stringify({
				subscriptions: [{ provider: "google-ai-ultra", index: 2, label: "secondary" }],
				pools: [],
				chains: [],
				presets: [],
			}),
		);
		writeFileSync(join(coldDir, "auth.json"), JSON.stringify(savedAuth));

		const coldRun = spawnSync(
			"pi",
			[
				"--agent-dir",
				coldDir,
				"--mode",
				"rpc",
				"--offline",
				"--no-extensions",
				"--no-skills",
				"--no-prompt-templates",
				"--no-context-files",
				"--extension",
				join(root, "tests", "fixtures", "google-ai-ultra.ts"),
			],
			{
				cwd: root,
				env: { ...process.env, TEST_COLD_OAUTH_BEFORE_SESSION: "1" },
				input: '{"id":"state","type":"get_state"}\n',
				encoding: "utf8",
				timeout: 15_000,
			},
		);
		assert.equal(coldRun.error, undefined, coldRun.error?.message);
		assert.equal(coldRun.status, 0, coldRun.stderr);
		assert.doesNotMatch(coldRun.stdout, /"type":"extension_error"/, coldRun.stdout);
		assert.match(coldRun.stdout, /"id":"state","type":"response","command":"get_state","success":true/);

		// 3. Verify `pi --agent-dir <dir> --list-models` lists google-ai-ultra-2 models cleanly
		const listRun = spawnSync(
			"pi",
			[
				"--agent-dir",
				coldDir,
				"--offline",
				"--no-extensions",
				"--extension",
				join(root, "extensions", "multi-sub.ts"),
				"--list-models",
			],
			{
				cwd: root,
				encoding: "utf8",
				timeout: 15_000,
			},
		);
		assert.equal(listRun.error, undefined, listRun.error?.message);
		assert.equal(listRun.status, 0, listRun.stderr);
		assert.match(listRun.stdout, /google-ai-ultra-2\s+gemini-4-hydrogen/);
		assert.match(listRun.stdout, /google-ai-ultra-2\s+gemini-4-carbon/);
	} finally {
		rmSync(coldDir, { recursive: true, force: true });
	}

	console.log("Google AI Ultra secondary account checks passed");
} finally {
	rmSync(agentDir, { recursive: true, force: true });
}
