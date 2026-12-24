import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { isAbsolute } from "node:path";

export function claudeEnvironment(provider: string, settings: NodeJS.ProcessEnv) {
	const env = { ...process.env, ...settings };
	const dir = provider === "claude-code" ? env.PI_CLAUDE_CODE_CONFIG_DIR : settings.PI_CLAUDE_CODE_CONFIG_DIR;
	if (provider !== "claude-code" && (!dir || !isAbsolute(dir))) {
		throw new Error("Missing Claude Code profile directory");
	}
	if (dir) env.CLAUDE_CONFIG_DIR = dir;
	delete env.ANTHROPIC_API_KEY;
	if (provider !== "claude-code") {
		delete env.CLAUDE_CODE_OAUTH_TOKEN;
		delete env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN;
		delete env.CLAUDE_CODE_OAUTH_SCOPES;
	}
	return env;
}

// Claude Code owns authentication. The experimental control request sends no user message.
export async function readClaudeUsage(
	provider: string,
	settings: NodeJS.ProcessEnv,
	signal?: AbortSignal,
): Promise<unknown> {
	const env = claudeEnvironment(provider, settings);
	const output = await new Promise<string>((resolve, reject) => {
		const child = execFile(env.PI_CLAUDE_CODE_COMMAND || "claude", [
			"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
			"--tools", "", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands",
			"--permission-mode", "dontAsk", "--no-session-persistence", "--settings", '{"disableAllHooks":true}',
		], { cwd: tmpdir(), env, timeout: 4000, killSignal: "SIGKILL", signal, windowsHide: true }, (error, stdout) => {
			if (error) reject(error);
			else resolve(stdout);
		});
		child.stdin?.on("error", reject);
		child.stdin?.end('{"type":"control_request","request_id":"quota","request":{"subtype":"get_usage"}}\n');
	});
	for (const line of output.trim().split("\n")) {
		const event = JSON.parse(line);
		const reply = event?.response;
		if (event?.type === "control_response" && reply?.request_id === "quota" && reply.subtype === "success"
			&& reply.response?.rate_limits_available === true) return reply.response;
	}
	throw new Error("Claude Code usage unavailable");
}
