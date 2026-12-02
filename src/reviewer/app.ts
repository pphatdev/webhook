import { json, verifySignature } from "../signature";
import type { Env, ReviewJob } from "../types";
import { GitHubClient, getInstallationToken } from "./github";

const AUTO_ACTIONS = new Set(["opened", "reopened", "synchronize", "ready_for_review"]);
/** Who may trigger a review by comment (keeps outsiders from spending your API budget). */
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** GitHub App webhook: queues PR reviews for PPhat Reviewer. */
export async function handleAppWebhook(request: Request, env: Env): Promise<Response> {
    const event = request.headers.get("x-github-event");
    const signature = request.headers.get("x-hub-signature-256");
    const delivery = request.headers.get("x-github-delivery") ?? "unknown";

    if (!event || !signature) {
        return new Response("Missing GitHub headers", { status: 400 });
    }

    const rawBody = await request.text();
    if (!(await verifySignature(env.GITHUB_APP_WEBHOOK_SECRET, rawBody, signature))) {
        return new Response("Invalid signature", { status: 401 });
    }

    if (event === "ping") {
        return json({ ok: true, pong: true, delivery });
    }

    let payload: unknown;
    try {
        payload = JSON.parse(rawBody);
    } catch {
        return new Response("Invalid JSON", { status: 400 });
    }

    const job = await toJob(env, event, payload);
    if (!job) return json({ ok: true, delivery, event, skipped: "not a review trigger" });

    await env.REVIEW_QUEUE.send(job);
    return json({ ok: true, delivery, event, queued: `${job.owner}/${job.repo}#${job.pullNumber}` }, 202);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function toJob(env: Env, event: string, p: any): Promise<ReviewJob | null> {
    const installationId: number | undefined = p.installation?.id;
    if (!installationId || !p.repository) return null;
    const owner: string = p.repository.owner.login;
    const repo: string = p.repository.name;

    if (event === "pull_request") {
        if (!AUTO_ACTIONS.has(p.action) || p.pull_request.draft) return null;
        return {
            installationId,
            owner,
            repo,
            pullNumber: p.pull_request.number,
            headSha: p.pull_request.head.sha,
            trigger: "auto",
        };
    }

    if (event === "issue_comment") {
        if (p.action !== "created" || !p.issue.pull_request) return null;
        if (p.comment.user.type === "Bot") return null;
        const extra = parseCommand(p.comment.body ?? "", env.BOT_MENTION);
        if (extra === null) return null;
        if (!TRUSTED.has(p.comment.author_association)) return null;

        // Acknowledge right away so the person knows the bot heard them.
        const token = await getInstallationToken(env, installationId);
        await new GitHubClient(token, owner, repo)
            .addReaction(p.comment.id, "eyes")
            .catch((e) => console.warn("reaction failed", e));

        return {
            installationId,
            owner,
            repo,
            pullNumber: p.issue.number,
            trigger: "command",
            extraInstructions: extra || undefined,
            requestedBy: p.comment.user.login,
        };
    }

    return null;
}

/**
 * Returns the text after the command ("" if none) when the comment asks for a review,
 * or null when it doesn't. Matches "/review ..." at the start of a line, or a mention
 * of the bot anywhere ("@pphat-reviewer please look at the auth changes").
 */
export function parseCommand(body: string, mention: string): string | null {
    const slash = body.match(/^\/review\b(.*)$/im);
    if (slash) return slash[1]!.trim();
    if (mention) {
        const idx = body.toLowerCase().indexOf(mention.toLowerCase());
        if (idx !== -1) {
            return (body.slice(0, idx) + body.slice(idx + mention.length)).trim();
        }
    }
    return null;
}
