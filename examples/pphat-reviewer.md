<!--
Copy this file to `.github/pphat-reviewer.md` in any repository to give
PPhat Reviewer project-specific guidance. It is read from the PR's base branch,
so a pull request can't change its own review rules.
-->

- This is a TypeScript monorepo; flag any use of `any` in exported APIs.
- Database access must go through `src/db/`; flag raw SQL elsewhere.
- Ignore formatting: Prettier runs in CI.
