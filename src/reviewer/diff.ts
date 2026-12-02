import type { PullFile } from "./github";

/** Files that are noise for a code review. */
const SKIP_PATTERNS = [
    /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock|go\.sum)$/,
    /\.min\.(js|css)$/,
    /\.(map|snap)$/,
    /(^|\/)(dist|build|vendor|node_modules)\//,
];

export interface AnnotatedFile {
    path: string;
    status: string;
    /** Diff text with new-file line numbers in a left gutter. */
    text: string;
    /** New-file line numbers that GitHub accepts a review comment on (RIGHT side). */
    commentable: Set<number>;
}

export interface PreparedDiff {
    files: AnnotatedFile[];
    skipped: { path: string; reason: string }[];
}

/**
 * Rewrites a unified-diff patch so every line carries its new-file line number:
 *
 *   @@ -10,3 +10,4 @@
 *     10   unchanged
 *     11 + added
 *        - removed
 *
 * Claude cites these numbers, and they map straight onto GitHub's `line` field.
 */
export function annotatePatch(patch: string): { text: string; commentable: Set<number> } {
    const out: string[] = [];
    const commentable = new Set<number>();
    let newLine = 0;
    for (const raw of patch.split("\n")) {
        const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
        if (hunk) {
            newLine = Number(hunk[1]);
            out.push(raw);
            continue;
        }
        if (raw.startsWith("\\")) continue; // "\ No newline at end of file"
        const marker = raw[0] ?? " ";
        const content = raw.slice(1);
        if (marker === "-") {
            out.push(`${"".padStart(6)} - ${content}`);
        } else {
            commentable.add(newLine);
            out.push(`${String(newLine).padStart(6)} ${marker === "+" ? "+" : " "} ${content}`);
            newLine++;
        }
    }
    return { text: out.join("\n"), commentable };
}

export function prepareDiff(files: PullFile[], maxChars: number): PreparedDiff {
    const result: PreparedDiff = { files: [], skipped: [] };
    let used = 0;
    // Smaller files first so one giant file doesn't crowd out everything else.
    const ordered = [...files].sort((a, b) => (a.patch?.length ?? 0) - (b.patch?.length ?? 0));
    for (const f of ordered) {
        if (f.status === "removed") {
            result.skipped.push({ path: f.filename, reason: "deleted" });
            continue;
        }
        if (SKIP_PATTERNS.some((p) => p.test(f.filename))) {
            result.skipped.push({ path: f.filename, reason: "generated or lockfile" });
            continue;
        }
        if (!f.patch) {
            result.skipped.push({ path: f.filename, reason: "binary or diff too large for GitHub to show" });
            continue;
        }
        const { text, commentable } = annotatePatch(f.patch);
        if (used + text.length > maxChars) {
            result.skipped.push({ path: f.filename, reason: "over the review size limit" });
            continue;
        }
        used += text.length;
        result.files.push({ path: f.filename, status: f.status, text, commentable });
    }
    // Present files in their original PR order.
    const order = new Map(files.map((f, i) => [f.filename, i]));
    result.files.sort((a, b) => order.get(a.path)! - order.get(b.path)!);
    return result;
}
