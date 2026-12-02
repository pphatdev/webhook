import { ReviewRefusedError, runReview, type ReviewResult } from "./claude";
import { prepareDiff, type PreparedDiff } from "./diff";
import { GitHubClient, getInstallationToken, type ReviewComment } from "./github";
import type { Env, ReviewJob } from "../types";

/** Hidden marker so the bot can recognise its own reviews. */
export const MARKER = "<!-- pphat-reviewer -->";
const REPO_INSTRUCTIONS_PATH = ".github/pphat-reviewer.md";

const SEVERITY_ICON: Record<string, string> = {
    critical: "🔴",
    major: "🟠",
    minor: "🟡",
    nit: "⚪",
};

export async function handleReviewJob(env: Env, job: ReviewJob): Promise<void> {
    const token = await getInstallationToken(env, job.installationId);
    const gh = new GitHubClient(token, job.owner, job.repo);
    const pr = await gh.getPull(job.pullNumber);

    if (pr.state !== "open") return;
    if (job.trigger === "auto") {
        if (pr.draft) return;
        // A newer push already queued its own review.
        if (job.headSha && job.headSha !== pr.head.sha) return;
        // Queue retries or duplicate webhooks: don't review the same commit twice.
        const reviews = await gh.listReviews(pr.number);
        if (reviews.some((r) => r.commit_id === pr.head.sha && r.body?.includes(MARKER))) return;
    }

    const files = await gh.listFiles(pr.number);
    const diff = prepareDiff(files, Number(env.MAX_DIFF_CHARS) || 400_000);
    if (diff.files.length === 0) {
        if (job.trigger === "command") {
            await gh.createIssueComment(
                pr.number,
                `${MARKER}\nNothing to review: every changed file is deleted, binary, generated, or too large.`,
            );
        }
        return;
    }

    const repoInstructions = await gh.getFileText(REPO_INSTRUCTIONS_PATH, pr.base.sha);

    let result: ReviewResult;
    try {
        result = await runReview(env, pr, diff, repoInstructions, job.extraInstructions);
    } catch (e) {
        if (e instanceof ReviewRefusedError) {
            await gh.createIssueComment(
                pr.number,
                `${MARKER}\nPPhat Reviewer couldn't review this PR: the model declined the request.`,
            );
            return;
        }
        throw e;
    }

    const { inline, orphaned } = toReviewComments(result, diff);
    const body = renderSummary(result, orphaned, diff, job);
    await gh.createReview(pr.number, pr.head.sha, body, inline);
}

/** Splits findings into ones GitHub will accept inline and ones that must go in the summary. */
export function toReviewComments(result: ReviewResult, diff: PreparedDiff) {
    const byPath = new Map(diff.files.map((f) => [f.path, f]));
    const inline: ReviewComment[] = [];
    const orphaned: ReviewResult["comments"] = [];
    for (const c of result.comments) {
        const file = byPath.get(c.path);
        if (!file || !file.commentable.has(c.line)) {
            orphaned.push(c);
            continue;
        }
        const comment: ReviewComment = {
            path: c.path,
            line: c.line,
            side: "RIGHT",
            body: `${SEVERITY_ICON[c.severity] ?? ""} **${c.severity}**: ${c.body}`,
        };
        // A range is only valid if every line in it is part of the diff.
        if (c.start_line > 0 && c.start_line < c.line) {
            let ok = true;
            for (let l = c.start_line; l <= c.line; l++) if (!file.commentable.has(l)) ok = false;
            if (ok) {
                comment.start_line = c.start_line;
                comment.start_side = "RIGHT";
            }
        }
        inline.push(comment);
    }
    return { inline, orphaned };
}

function renderSummary(
    result: ReviewResult,
    orphaned: ReviewResult["comments"],
    diff: PreparedDiff,
    job: ReviewJob,
): string {
    const counts = result.comments.reduce<Record<string, number>>((acc, c) => {
        acc[c.severity] = (acc[c.severity] ?? 0) + 1;
        return acc;
    }, {});
    const tally = ["critical", "major", "minor", "nit"]
        .filter((s) => counts[s])
        .map((s) => `${SEVERITY_ICON[s]} ${counts[s]} ${s}`)
        .join(" · ");

    const lines = [MARKER, "## 🤖 PPhat Reviewer", "", result.summary.trim(), ""];
    lines.push(tally ? `**Findings:** ${tally}` : "**No issues found.**");

    if (orphaned.length) {
        lines.push("", "### Other findings", "");
        for (const c of orphaned) {
            lines.push(`- ${SEVERITY_ICON[c.severity] ?? ""} **${c.severity}** \`${c.path}:${c.line}\`: ${c.body}`);
        }
    }
    if (diff.skipped.length) {
        lines.push(
            "",
            `<details><summary>${diff.skipped.length} file(s) not reviewed</summary>`,
            "",
            ...diff.skipped.map((s) => `- \`${s.path}\`: ${s.reason}`),
            "",
            "</details>",
        );
    }
    const who = job.requestedBy ? ` · requested by @${job.requestedBy}` : "";
    lines.push("", `<sub>Reviewed ${diff.files.length} file(s)${who}. Comment \`/review\` to run again.</sub>`);
    return lines.join("\n");
}
