import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import lockfile from "proper-lockfile";

const ACTIVE_MS = 5 * 60_000;

// Claude Code's user tier is a relative hint, not a token budget or a price.
export function claudeTier(configDir?: string) {
	if (!configDir || !isAbsolute(configDir)) return;
	try {
		const account = JSON.parse(readFileSync(join(configDir, ".claude.json"), "utf8"))?.oauthAccount;
		const tier = account?.userRateLimitTier;
		const match = typeof tier === "string" && /^default_claude_max_(5|20)x$/.exec(tier);
		const capacity = match ? Number(match[1]) : tier === "default_claude_pro" ? 1 : undefined;
		const team = typeof account?.seatTier === "string" && account.seatTier.startsWith("team_");
		if (capacity) return { capacity, label: `${team ? "Team · " : ""}${capacity}× tier` };
	} catch {
		// Metadata is optional; never log the CLI's settings or authentication details.
	}
}

export function bestAccount(
	preferred: string,
	scores: Map<string, number>,
	capacities: Map<string, number>,
	active: Map<string, number>,
): string {
	const comparable = [...scores.keys()].every(member => capacities.has(member));
	const adjusted = (member: string) => {
		const capacity = comparable ? capacities.get(member) ?? 1 : 1;
		return (scores.get(member) ?? -1) * capacity / (1 + (active.get(member) ?? 0));
	};
	let best = preferred;
	for (const member of scores.keys()) {
		if (adjusted(member) > adjusted(best)) best = member;
	}
	return best;
}

// One short-lived reservation per live Pi session. Store no session paths or prompts.
export class ClaudeActivity {
	private readonly dir: string;
	private readonly file: string;
	private heartbeat?: ReturnType<typeof setInterval>;
	private current?: string;

	constructor(dir: string) {
		this.dir = dir;
		this.file = join(dir, `${randomUUID()}.json`);
	}

	counts(includeSelf = true, now = Date.now()): Map<string, number> {
		const counts = new Map<string, number>();
		let files: string[];
		try { files = readdirSync(this.dir); } catch { return counts; }
		for (const name of files) {
			if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
			const path = join(this.dir, name);
			if (!includeSelf && path === this.file) continue;
			try {
				const { provider, at, pid } = JSON.parse(readFileSync(path, "utf8"));
				if (typeof provider !== "string" || !Number.isSafeInteger(at) || !Number.isSafeInteger(pid) || pid <= 0) continue;
				try {
					process.kill(pid, 0);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ESRCH") unlinkSync(path);
					continue;
				}
				if (at > now || now - at >= ACTIVE_MS) continue;
				counts.set(provider, (counts.get(provider) ?? 0) + 1);
			} catch { /* A closed or crashed session is not active. */ }
		}
		return counts;
	}

	private touch() {
		if (!this.current) return;
		try {
			mkdirSync(this.dir, { recursive: true, mode: 0o700 });
			writeFileSync(this.file + ".tmp", JSON.stringify({
				provider: this.current, at: Date.now(), pid: process.pid,
			}), { mode: 0o600 });
			renameSync(this.file + ".tmp", this.file);
		} catch { /* Read-only agent directory: quota routing can still run. */ }
	}

	start(provider: string) {
		if (this.heartbeat && this.current === provider) return;
		this.current = provider;
		this.touch();
		this.heartbeat ??= setInterval(() => this.touch(), 60_000).unref();
	}

	// Serialize only the count-and-reserve step, never a network or CLI call.
	async reserve(preferred: string, scores: Map<string, number>, capacities: Map<string, number>, signal?: AbortSignal) {
		let release: (() => Promise<void>) | undefined;
		try {
			mkdirSync(this.dir, { recursive: true, mode: 0o700 });
			release = await lockfile.lock(this.dir, { retries: { retries: 8, minTimeout: 10, maxTimeout: 75 } });
		} catch { /* Best effort if the lock is unavailable. */ }
		try {
			// The first turn may already have started on its original account while we waited.
			signal?.throwIfAborted();
			const chosen = bestAccount(preferred, scores, capacities, this.counts(false));
			this.current = chosen;
			this.touch();
			return chosen;
		} finally {
			await release?.().catch(() => {});
		}
	}

	finish() {
		if (!this.heartbeat) return;
		clearInterval(this.heartbeat);
		this.heartbeat = undefined;
		this.touch();
	}

	clear() {
		this.current = undefined;
		this.finish();
		try { unlinkSync(this.file); } catch { /* No reservation. */ }
	}
}
