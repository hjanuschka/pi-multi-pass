import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import multiPass from "../../extensions/multi-sub.ts";

function fakeJwt(payload: Record<string, unknown>): string {
	const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
	const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
	return `${header}.${body}.test-signature`;
}

function decodeJwtPart(jwt: string, index: number): Record<string, any> {
	return JSON.parse(Buffer.from(jwt.split(".")[index] ?? "", "base64url").toString("utf8"));
}

export default async function (pi: any) {
	const commands = new Map<string, any>();
	let capturedUltraConfig: any;
	multiPass({
		...pi,
		registerProvider(name: string, config: any) {
			if (name === "google-ai-ultra-2") capturedUltraConfig = config;
			pi.registerProvider(name, config);
		},
		registerCommand(name: string, command: any) {
			commands.set(name, command);
			pi.registerCommand(name, command);
		},
	});

	if (process.env.TEST_COLD_OAUTH_BEFORE_SESSION === "1") {
		assert.ok(capturedUltraConfig?.oauth, "google-ai-ultra-2 oauth config must be registered during load");
		const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
		const dpopKey = await crypto.subtle.exportKey("jwk", privateKey);
		const realFetch = globalThis.fetch;
		let hitTokenEndpoint = false;
		globalThis.fetch = (async (input: any, init?: any) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url === "https://oauth2.googleapis.com/token") {
				hitTokenEndpoint = true;
				const dpop = new Headers(init?.headers).get("dpop");
				assert.ok(dpop, "cold-start refresh must sign a DPoP proof");
				return new Response(
					JSON.stringify({ access_token: "cold-refreshed-access", expires_in: 3600 }),
					{ status: 200, headers: { "content-type": "application/json", "dpop-nonce": "cold-nonce" } },
				);
			}
			return realFetch(input, init);
		}) as typeof fetch;
		try {
			const refreshed = await capturedUltraConfig.oauth.refreshToken(
				{
					type: "oauth",
					access: "expired-access",
					refresh: "cold-refresh-token",
					expires: 1,
					dpopKey,
				},
				new AbortController().signal,
			);
			assert.equal(hitTokenEndpoint, true);
			assert.equal(refreshed.access, "cold-refreshed-access");
			assert.equal(refreshed.dpopNonce, "cold-nonce");
		} finally {
			globalThis.fetch = realFetch;
		}
	}

	pi.registerCommand("check-google-ai-ultra", {
		description: "Offline regression checks for Google AI Ultra secondary accounts",
		handler: async (_args: string, ctx: any) =>
			Promise.resolve()
				.then(async () => {
					const registry = ctx.modelRegistry;
					const providerId = "google-ai-ultra-2";

					// 1. Registration metadata & cloned models
					const registered = registry.getRegisteredProviderConfig(providerId);
					assert.ok(registered, "google-ai-ultra-2 must be registered");
					assert.equal(registered.name, "secondary \u2014 Google AI Ultra plan #2");
					assert.equal(registered.authHeader, true, "google-ai-ultra-2 must enable authHeader for Bearer auth");
					assert.equal(registered.api, "google-interactions");
					assert.equal(registered.baseUrl, "https://generativelanguage.googleapis.com/v1beta");
					assert.equal(registered.oauth?.isSubscription, true);

					const builtinIds = getBuiltinModels("google-ai-ultra").map((m: any) => m.id).sort();
					assert.ok(builtinIds.includes("gemini-4-hydrogen"));
					const clonedIds = registry
						.getAll()
						.filter((m: any) => m.provider === providerId)
						.map((m: any) => m.id)
						.sort();
					assert.deepEqual(clonedIds, builtinIds);

					const provider = registry.getProvider(providerId);
					assert.ok(provider?.auth?.oauth, "composed provider must expose oauth flow");
					assert.equal(provider.auth.oauth.isSubscription, true);

					// 2. End-to-end OAuth login (loopback callback + PKCE + DPoP proof) & token refresh
					const realFetch = globalThis.fetch;
					let expectedNonce = "";
					let tokenCalls = 0;
					let refreshAttempt = 0;

					globalThis.fetch = (async (input: any, init?: any) => {
						const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
						if (url === "https://oauth2.googleapis.com/token") {
							tokenCalls += 1;
							const headers = new Headers(init?.headers);
							const dpop = headers.get("dpop");
							assert.ok(dpop, "token endpoint request must include DPoP proof header");
							const dpopHeader = decodeJwtPart(dpop, 0);
							const dpopPayload = decodeJwtPart(dpop, 1);
							assert.equal(dpopHeader.typ, "dpop+jwt");
							assert.equal(dpopHeader.alg, "ES256");
							assert.equal(dpopHeader.jwk?.crv, "P-256");
							assert.equal(dpopPayload.htm, "POST");
							assert.equal(dpopPayload.htu, "https://oauth2.googleapis.com/token");

							const params = new URLSearchParams(String(init?.body ?? ""));
							const grantType = params.get("grant_type");
							const clientId = params.get("client_id");
							assert.ok(clientId, "token exchange must carry pi's Google OAuth client_id");

							if (grantType === "authorization_code") {
								assert.equal(params.get("code"), "test-ultra-auth-code");
								assert.ok(params.get("code_verifier"), "PKCE code_verifier must be present");
								const idToken = fakeJwt({
									iss: "https://accounts.google.com",
									aud: clientId,
									nonce: expectedNonce,
									exp: Math.floor(Date.now() / 1000) + 3600,
								});
								return new Response(
									JSON.stringify({
										access_token: "ultra2-initial-access",
										refresh_token: "ultra2-refresh-token",
										expires_in: 3600,
										scope: "openid email profile https://www.googleapis.com/auth/generative-language.peruserquota",
										id_token: idToken,
									}),
									{ status: 200, headers: { "content-type": "application/json" } },
								);
							}

							if (grantType === "refresh_token") {
								refreshAttempt += 1;
								assert.equal(params.get("refresh_token"), "ultra2-refresh-token");
								if (refreshAttempt === 1) {
									return new Response(
										JSON.stringify({ error: "use_dpop_nonce" }),
										{
											status: 400,
											headers: {
												"content-type": "application/json",
												"dpop-nonce": "server-nonce-1",
											},
										},
									);
								}
								assert.equal(dpopPayload.nonce, "server-nonce-1");
								return new Response(
									JSON.stringify({
										access_token: "ultra2-refreshed-access",
										expires_in: 3600,
									}),
									{
										status: 200,
										headers: {
											"content-type": "application/json",
											"dpop-nonce": "server-nonce-2",
										},
									},
								);
							}

							throw new Error(`Unexpected grant_type: ${grantType}`);
						}
						return realFetch(input, init);
					}) as typeof fetch;

					let refreshedCredential: any;
					try {
						let callbackPromise: Promise<Response> | undefined;
						let resolveManualPrompt: (() => void) | undefined;
						const loginAbort = new AbortController();

						const loggedIn = await provider.auth.oauth.login({
							signal: loginAbort.signal,
							notify(event: any) {
								if (event.type === "auth_url" && event.url) {
									const authUrl = new URL(event.url);
									assert.equal(`${authUrl.origin}${authUrl.pathname}`, "https://accounts.google.com/o/oauth2/v2/auth");
									assert.match(
										authUrl.searchParams.get("scope") ?? "",
										/generative-language\.peruserquota/,
									);
									assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
									const redirectUri = authUrl.searchParams.get("redirect_uri");
									const state = authUrl.searchParams.get("state");
									expectedNonce = authUrl.searchParams.get("nonce") ?? "";
									assert.ok(redirectUri && state && expectedNonce);
									callbackPromise = realFetch(
										`${redirectUri}?code=test-ultra-auth-code&state=${encodeURIComponent(state)}`,
									);
								}
							},
							prompt() {
								return new Promise<string>((_resolve, reject) => {
									resolveManualPrompt = () => reject(new Error("manual prompt closed"));
								});
							},
						});
						resolveManualPrompt?.();
						const callbackRes = await callbackPromise;
						assert.equal(callbackRes?.status, 200);
						assert.equal(loggedIn.type, "oauth");
						assert.equal(loggedIn.access, "ultra2-initial-access");
						assert.equal(loggedIn.refresh, "ultra2-refresh-token");
						assert.equal(loggedIn.dpopKey?.kty, "EC");
						assert.equal(loggedIn.dpopKey?.crv, "P-256");
						assert.equal(typeof loggedIn.dpopKey?.d, "string");

						refreshedCredential = await provider.auth.oauth.refresh(
							loggedIn,
							new AbortController().signal,
						);
						assert.equal(refreshedCredential.type, "oauth");
						assert.equal(refreshedCredential.access, "ultra2-refreshed-access");
						assert.equal(refreshedCredential.dpopNonce, "server-nonce-2");
						assert.deepEqual(refreshedCredential.dpopKey, loggedIn.dpopKey);
						assert.equal(tokenCalls, 3);
					} finally {
						globalThis.fetch = realFetch;
					}

					// 3. Real request dispatch via pi ModelRegistry/ModelRuntime (verifies Authorization: Bearer header)
					writeFileSync(
						join(getAgentDir(), "auth.json"),
						JSON.stringify({ [providerId]: refreshedCredential }),
					);
					await registry.refresh({ allowNetwork: false });

					const hydrogen = registry.find(providerId, "gemini-4-hydrogen");
					assert.ok(hydrogen, "gemini-4-hydrogen must exist on google-ai-ultra-2");
					assert.equal(registry.isUsingOAuth(hydrogen), true);
					assert.ok(
						registry.getAvailable().some((m: any) => m.provider === providerId && m.id === "gemini-4-hydrogen"),
						"authenticated google-ai-ultra-2 models must appear in getAvailable()",
					);

					const seenRequests: Array<{ url: string; authHeader: string | null; body: any }> = [];
					const mockInteractionsFetch = async (input: any, init?: any) => {
						const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
						const headers = new Headers(init?.headers);
						seenRequests.push({
							url,
							authHeader: headers.get("authorization"),
							body: JSON.parse(String(init?.body ?? "{}")),
						});
						const sseFrames = [
							{ event_type: "step.start", index: 0, step: { type: "model_output" } },
							{ event_type: "step.delta", index: 0, delta: { type: "text", text: "ultra-2-ok" } },
							{ event_type: "step.stop", index: 0 },
							{
								event_type: "interaction.completed",
								interaction: {
									id: "int_ultra_2",
									status: "completed",
									usage: { total_input_tokens: 4, total_output_tokens: 2, total_tokens: 6 },
								},
							},
						];
						const streamBody =
							sseFrames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n";
						return new Response(streamBody, {
							status: 200,
							headers: { "content-type": "text/event-stream" },
						});
					};

					const reply = await registry.complete(
						hydrogen,
						{ messages: [{ role: "user", content: "ping secondary ultra", timestamp: 1 }] },
						{ fetch: mockInteractionsFetch as any, reasoning: "low", maxTokens: 128 },
					);
					assert.equal(reply.stopReason, "stop", reply.errorMessage);
					assert.equal(
						reply.content.find((block: any) => block.type === "text")?.text,
						"ultra-2-ok",
					);
					assert.equal(seenRequests.length, 1);
					assert.equal(
						seenRequests[0].url,
						"https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota",
					);
					assert.equal(seenRequests[0].authHeader, "Bearer ultra2-refreshed-access");
					assert.equal(seenRequests[0].body.model, "gemini-4-hydrogen");

					// 4. Preset picker includes both built-in google-ai-ultra and google-ai-ultra-2
					let presetProviderOptions: string[] = [];
					const quiet = { notify() {}, setStatus() {} };
					await commands.get("mp-preset").handler("create", {
						...ctx,
						hasUI: false,
						ui: {
							...quiet,
							async input() {
								return "ultra-preset";
							},
							async select(_title: string, options: string[]) {
								presetProviderOptions = options;
								return undefined;
							},
						},
					});
					assert.ok(
						presetProviderOptions.some((line) => line.startsWith("google-ai-ultra -- ")),
						"built-in google-ai-ultra must be selectable in /mp-preset create",
					);
					assert.ok(
						presetProviderOptions.some((line) => line.startsWith("google-ai-ultra-2 -- secondary")),
						"google-ai-ultra-2 must be selectable in /mp-preset create",
					);

					ctx.ui.notify("Google AI Ultra secondary account checks passed", "info");
				})
				.catch((error) => {
					console.error(`Google AI Ultra check failed: ${error.stack}`);
					ctx.ui.notify(`Google AI Ultra check failed: ${error.stack}`, "error");
				}),
	});
}
