import { json, verifySignature } from "./signature";
import type { Env } from "./types";

/** Repository webhook: triggers a Cloudflare Pages deploy on qualifying push/release events. */
export async function handleDeployWebhook(request: Request, env: Env): Promise<Response> {
    const event = request.headers.get("x-github-event");
    const signature = request.headers.get("x-hub-signature-256");
    const delivery = request.headers.get("x-github-delivery") ?? "unknown";

    if (!event || !signature) {
        return new Response("Missing GitHub headers", { status: 400 });
    }

    const rawBody = await request.text();

    const valid = await verifySignature(env.GITHUB_WEBHOOK_SECRET, rawBody, signature);
    if (!valid) {
        return new Response("Invalid signature", { status: 401 });
    }

    if (event === "ping") {
        return json({ ok: true, pong: true, delivery });
    }

    let payload: GithubPayload;
    try {
        payload = JSON.parse(rawBody);
    } catch {
        return new Response("Invalid JSON", { status: 400 });
    }

    const decision = shouldRebuild(event, payload, env.TRIGGER_BRANCH);
    if (!decision.rebuild) {
        return json({ ok: true, delivery, event, skipped: decision.reason });
    }

    const hookRes = await fetch(env.PAGES_DEPLOY_HOOK_URL, {
        method: "POST",
        cache: "no-store",
    });
    const detail = await hookRes.text().catch(() => "");

    const success = hookRes.status >= 200 && hookRes.status < 400;
    if (!success) {
        return json(
            { ok: false, delivery, event, deployStatus: hookRes.status, detail },
            502,
        );
    }

    return json({ ok: true, delivery, event, triggered: decision.reason, deployStatus: hookRes.status });
}

interface GithubPayload {
    ref?: string;
    action?: string;
    release?: { draft?: boolean; prerelease?: boolean };
}

function shouldRebuild(
    event: string,
    payload: GithubPayload,
    triggerBranch: string,
): { rebuild: boolean; reason: string } {
    if (event === "push") {
        if (payload.ref !== triggerBranch) {
            return { rebuild: false, reason: `push to ${payload.ref} ignored (only ${triggerBranch})` };
        }
        return { rebuild: true, reason: `push to ${triggerBranch}` };
    }

    if (event === "release") {
        if (payload.action !== "published") {
            return { rebuild: false, reason: `release ${payload.action} ignored (only published)` };
        }
        if (payload.release?.draft || payload.release?.prerelease) {
            return { rebuild: false, reason: "draft/prerelease ignored" };
        }
        return { rebuild: true, reason: "release published" };
    }

    return { rebuild: false, reason: `event ${event} not configured to rebuild` };
}
