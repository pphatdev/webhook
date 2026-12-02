import { describe, expect, it } from "vitest";
import { annotatePatch, prepareDiff } from "../src/reviewer/diff";
import { parseCommand } from "../src/reviewer/app";
import { toReviewComments } from "../src/reviewer/review";

const PATCH = `@@ -10,4 +10,5 @@ function foo() {
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 return a;
\\ No newline at end of file`;

describe("annotatePatch", () => {
    it("numbers new-file lines and skips removed ones", () => {
        const { text, commentable } = annotatePatch(PATCH);
        expect([...commentable]).toEqual([10, 11, 12, 13]);
        expect(text).toContain("    11 + const b = 3;");
        expect(text).toContain("       - const b = 2;");
        expect(text).not.toContain("No newline");
    });
});

describe("prepareDiff", () => {
    it("skips lockfiles, deleted and binary files, and respects the size limit", () => {
        const d = prepareDiff(
            [
                { filename: "package-lock.json", status: "modified", additions: 1, deletions: 0, patch: PATCH },
                { filename: "old.ts", status: "removed", additions: 0, deletions: 3, patch: PATCH },
                { filename: "img.png", status: "added", additions: 0, deletions: 0 },
                { filename: "a.ts", status: "modified", additions: 2, deletions: 1, patch: PATCH },
                { filename: "big.ts", status: "modified", additions: 2, deletions: 1, patch: PATCH.repeat(50) },
            ],
            1000,
        );
        expect(d.files.map((f) => f.path)).toEqual(["a.ts"]);
        expect(d.skipped.map((s) => s.path).sort()).toEqual(["big.ts", "img.png", "old.ts", "package-lock.json"]);
    });
});

describe("parseCommand", () => {
    it("detects /review and mentions", () => {
        expect(parseCommand("/review", "@pphat-reviewer")).toBe("");
        expect(parseCommand("thanks!\n/review focus on security", "@pphat-reviewer")).toBe("focus on security");
        expect(parseCommand("@PPhat-Reviewer check auth", "@pphat-reviewer")).toBe("check auth");
        expect(parseCommand("looks good to me", "@pphat-reviewer")).toBeNull();
        expect(parseCommand("see /reviewer docs", "@pphat-reviewer")).toBeNull();
    });
});

describe("toReviewComments", () => {
    it("keeps valid inline comments and moves the rest to the summary", () => {
        const diff = prepareDiff(
            [{ filename: "a.ts", status: "modified", additions: 2, deletions: 1, patch: PATCH }],
            10_000,
        );
        const { inline, orphaned } = toReviewComments(
            {
                summary: "",
                comments: [
                    { path: "a.ts", line: 12, start_line: 11, severity: "major", body: "x" },
                    { path: "a.ts", line: 99, start_line: 0, severity: "minor", body: "y" },
                    { path: "nope.ts", line: 1, start_line: 0, severity: "nit", body: "z" },
                ],
            },
            diff,
        );
        expect(inline).toHaveLength(1);
        expect(inline[0]).toMatchObject({ path: "a.ts", line: 12, start_line: 11, side: "RIGHT" });
        expect(orphaned.map((c) => c.body)).toEqual(["y", "z"]);
    });
});
