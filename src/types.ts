export interface Env {
    // Repository webhook → Cloudflare Pages deploy (see deploy.ts)
    GITHUB_WEBHOOK_SECRET: string;
    PAGES_DEPLOY_HOOK_URL: string;
    TRIGGER_BRANCH: string;

    // PPhat Reviewer GitHub App (see reviewer/)
    REVIEW_QUEUE: Queue<ReviewJob>;
    GITHUB_APP_ID: string;
    /** GitHub App webhook secret (separate from the repository webhook secret above). */
    GITHUB_APP_WEBHOOK_SECRET: string;
    /** GitHub App private key in PKCS#8 PEM format (BEGIN PRIVATE KEY). */
    GITHUB_PRIVATE_KEY: string;
    ANTHROPIC_API_KEY: string;
    BOT_MENTION: string;
    CLAUDE_MODEL: string;
    CLAUDE_EFFORT: string;
    MAX_DIFF_CHARS: string;
}

export interface ReviewJob {
    installationId: number;
    owner: string;
    repo: string;
    pullNumber: number;
    /** Head SHA when the job was queued. Automatic jobs are dropped if the PR moved on. */
    headSha?: string;
    trigger: "auto" | "command";
    /** Extra instructions typed after the review command, e.g. "/review focus on security". */
    extraInstructions?: string;
    requestedBy?: string;
}
