import { handleDeployWebhook } from "./deploy";
import { handleAppWebhook } from "./reviewer/app";
import { handleReviewJob } from "./reviewer/review";
import type { Env, ReviewJob } from "./types";

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        if (request.method === "GET") {
            return Response.redirect("https://registry.pphat.me", 302);
        }

        if (request.method !== "POST") {
            return new Response("Method Not Allowed", { status: 405 });
        }

        // PPhat Reviewer GitHub App deliveries.
        if (new URL(request.url).pathname === "/github-app") {
            return handleAppWebhook(request, env);
        }

        // Everything else is the repository webhook → Pages deploy (unchanged behavior).
        return handleDeployWebhook(request, env);
    },

    // Runs PR reviews queued by the GitHub App webhook (up to 15 min per review).
    async queue(batch: MessageBatch<ReviewJob>, env: Env): Promise<void> {
        for (const msg of batch.messages) {
            try {
                await handleReviewJob(env, msg.body);
                msg.ack();
            } catch (e) {
                console.error("review failed", msg.body, e);
                msg.retry({ delaySeconds: 30 });
            }
        }
    },
} satisfies ExportedHandler<Env, ReviewJob>;
