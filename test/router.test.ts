import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/types";

async function sign(secret: string, body: string) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
    return "sha256=" + [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function makeEnv() {
    const send = vi.fn();
    const env = {
        GITHUB_WEBHOOK_SECRET: "repo-secret",
        GITHUB_APP_WEBHOOK_SECRET: "app-secret",
        TRIGGER_BRANCH: "refs/heads/main",
        PAGES_DEPLOY_HOOK_URL: "https://deploy.invalid/hook",
        BOT_MENTION: "@pphat-reviewer",
        REVIEW_QUEUE: { send },
    } as unknown as Env;
    return { env, send };
}

async function post(env: Env, path: string, event: string, payload: unknown, secret: string) {
    const body = JSON.stringify(payload);
    const req = new Request(`https://w.example${path}`, {
        method: "POST",
        body,
        headers: { "x-github-event": event, "x-hub-signature-256": await sign(secret, body) },
    });
    return worker.fetch(req, env);
}

const PR = {
    action: "opened",
    installation: { id: 7 },
    repository: { name: "r", owner: { login: "o" } },
    pull_request: { number: 3, draft: false, head: { sha: "abc" } },
};

describe("router", () => {
    it("queues a review for an App pull_request event", async () => {
        const { env, send } = makeEnv();
        const res = await post(env, "/github-app", "pull_request", PR, "app-secret");
        expect(res.status).toBe(202);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ owner: "o", repo: "r", pullNumber: 3, trigger: "auto" }));
    });

    it("skips draft PRs", async () => {
        const { env, send } = makeEnv();
        const res = await post(env, "/github-app", "pull_request", { ...PR, pull_request: { ...PR.pull_request, draft: true } }, "app-secret");
        expect(res.status).toBe(200);
        expect(send).not.toHaveBeenCalled();
    });

    it("keeps the two secrets separate", async () => {
        const { env } = makeEnv();
        expect((await post(env, "/github-app", "ping", {}, "repo-secret")).status).toBe(401);
        expect((await post(env, "/", "ping", {}, "app-secret")).status).toBe(401);
    });

    it("leaves the deploy webhook behavior unchanged", async () => {
        const { env, send } = makeEnv();
        const ping = await post(env, "/", "ping", {}, "repo-secret");
        expect(await ping.json()).toMatchObject({ ok: true, pong: true });
        const push = await post(env, "/", "push", { ref: "refs/heads/dev" }, "repo-secret");
        expect(await push.json()).toMatchObject({ skipped: "push to refs/heads/dev ignored (only refs/heads/main)" });
        expect(send).not.toHaveBeenCalled();
    });
});
