import githubAppJwt from "universal-github-app-jwt";
import type { Env } from "../types";

const API = "https://api.github.com";

export class GitHubError extends Error {
    constructor(
        public status: number,
        message: string,
    ) {
        super(message);
    }
}

async function request<T>(
    token: string,
    method: string,
    path: string,
    body?: unknown,
    accept = "application/vnd.github+json",
): Promise<T> {
    const res = await fetch(`${API}${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: accept,
            "User-Agent": "pphat-reviewer",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
        throw new GitHubError(res.status, `${method} ${path} -> ${res.status}: ${await res.text()}`);
    }
    if (res.status === 204) return undefined as T;
    return (accept.includes("raw") ? res.text() : res.json()) as Promise<T>;
}

export async function getInstallationToken(env: Env, installationId: number): Promise<string> {
    const { token: jwt } = await githubAppJwt({
        id: env.GITHUB_APP_ID,
        privateKey: env.GITHUB_PRIVATE_KEY.replace(/\\n/g, "\n"),
    });
    const res = await request<{ token: string }>(
        jwt,
        "POST",
        `/app/installations/${installationId}/access_tokens`,
    );
    return res.token;
}

export interface PullRequest {
    number: number;
    title: string;
    body: string | null;
    draft: boolean;
    state: string;
    user: { login: string };
    head: { sha: string; ref: string };
    base: { sha: string; ref: string };
}

export interface PullFile {
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    patch?: string;
    previous_filename?: string;
}

export interface ReviewComment {
    path: string;
    line: number;
    side: "RIGHT";
    start_line?: number;
    start_side?: "RIGHT";
    body: string;
}

export class GitHubClient {
    constructor(
        private token: string,
        private owner: string,
        private repo: string,
    ) {}

    private get base() {
        return `/repos/${this.owner}/${this.repo}`;
    }

    getPull(n: number) {
        return request<PullRequest>(this.token, "GET", `${this.base}/pulls/${n}`);
    }

    async listFiles(n: number): Promise<PullFile[]> {
        const all: PullFile[] = [];
        // GitHub returns at most 3000 files for a PR.
        for (let page = 1; page <= 30; page++) {
            const batch = await request<PullFile[]>(
                this.token,
                "GET",
                `${this.base}/pulls/${n}/files?per_page=100&page=${page}`,
            );
            all.push(...batch);
            if (batch.length < 100) break;
        }
        return all;
    }

    /** Reads a file at a ref, or returns null if it doesn't exist. */
    async getFileText(path: string, ref: string): Promise<string | null> {
        try {
            return await request<string>(
                this.token,
                "GET",
                `${this.base}/contents/${encodeURIComponent(path).replace(/%2F/g, "/")}?ref=${ref}`,
                undefined,
                "application/vnd.github.raw+json",
            );
        } catch (e) {
            if (e instanceof GitHubError && e.status === 404) return null;
            throw e;
        }
    }

    listReviews(n: number) {
        return request<{ user: { type: string } | null; body: string; commit_id: string }[]>(
            this.token,
            "GET",
            `${this.base}/pulls/${n}/reviews?per_page=100`,
        );
    }

    createReview(n: number, commitId: string, body: string, comments: ReviewComment[]) {
        return request(this.token, "POST", `${this.base}/pulls/${n}/reviews`, {
            commit_id: commitId,
            event: "COMMENT",
            body,
            comments,
        });
    }

    createIssueComment(n: number, body: string) {
        return request(this.token, "POST", `${this.base}/issues/${n}/comments`, { body });
    }

    addReaction(commentId: number, content: "eyes" | "+1" | "confused") {
        return request(this.token, "POST", `${this.base}/issues/comments/${commentId}/reactions`, {
            content,
        });
    }
}
