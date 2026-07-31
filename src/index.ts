interface Env {
    GITHUB_WEBHOOK_SECRET: string;
    PAGES_DEPLOY_HOOK_URL: string;
    TRIGGER_BRANCH: string;
}

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        if (request.method === "GET") {
            return Response.redirect("https://registry.pphat.me", 302);
        }

        if (request.method !== "POST") {
            return new Response("Method Not Allowed", { status: 405 });
        }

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
    },
};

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

async function verifySignature(
    secret: string,
    body: string,
    signatureHeader: string,
): Promise<boolean> {
    if (!signatureHeader.startsWith("sha256=")) return false;
    const receivedHex = signatureHeader.slice("sha256=".length);
    const received = hexToBytes(receivedHex);
    if (!received) return false;

    const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    );
    const expected = new Uint8Array(
        await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)),
    );

    return timingSafeEqual(expected, received);
}

function hexToBytes(hex: string): Uint8Array | null {
    if (hex.length % 2 !== 0) return null;
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) {
        const byte = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
        if (Number.isNaN(byte)) return null;
        out[i] = byte;
    }
    return out;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
    });
}
