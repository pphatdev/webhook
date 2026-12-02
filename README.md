# webhook

A Cloudflare Worker that receives GitHub webhook events, verifies their signature, and triggers a Cloudflare Pages deploy hook on qualifying `push` and `release` events.

## How it works

1. GitHub POSTs a webhook to the Worker.
2. The Worker validates the `X-Hub-Signature-256` header against `GITHUB_WEBHOOK_SECRET` using an HMAC-SHA256 timing-safe comparison.
3. If the event qualifies, the Worker POSTs to `PAGES_DEPLOY_HOOK_URL` to trigger a build.

### Rebuild rules

| Event     | Condition                                                                 | Result   |
| --------- | ------------------------------------------------------------------------- | -------- |
| `ping`    | any                                                                       | pong     |
| `push`    | `ref === TRIGGER_BRANCH` (default `refs/heads/main`)                      | rebuild  |
| `push`    | any other ref                                                             | skipped  |
| `release` | `action === "published"` and not a draft/prerelease                       | rebuild  |
| `release` | draft, prerelease, or any other action                                    | skipped  |
| other     | any                                                                       | skipped  |

## Configuration

### `wrangler.jsonc` vars

- `TRIGGER_BRANCH` — the ref that push events must match to trigger a rebuild. Default: `refs/heads/main`.

### Secrets

- `GITHUB_WEBHOOK_SECRET` — the shared secret configured on the GitHub webhook.
- `PAGES_DEPLOY_HOOK_URL` — the Cloudflare Pages deploy hook URL to POST to.

For local development, copy the example file:

```sh
cp .dev.vars.example .dev.vars
```

Then fill in `PAGES_DEPLOY_HOOK_URL` (and rotate the example secret).

For production, upload secrets with wrangler:

```sh
wrangler secret put GITHUB_WEBHOOK_SECRET
wrangler secret put PAGES_DEPLOY_HOOK_URL
```

## Development

```sh
npm install
npm run dev
```

## Deploy

```sh
wrangler deploy
```

## Configure the GitHub webhook

In your repository's **Settings → Webhooks → Add webhook**:

- **Payload URL**: your deployed Worker URL
- **Content type**: `application/json`
- **Secret**: the same value as `GITHUB_WEBHOOK_SECRET`
- **Events**: select `Pushes` and `Releases` (or "Send me everything")

## Responses

All JSON responses include the GitHub `x-github-delivery` id for correlation.

- `200` — event handled (either triggered a deploy or skipped with a reason)
- `400` — missing GitHub headers or invalid JSON body
- `401` — signature verification failed
- `405` — non-POST request
- `502` — deploy hook returned a non-OK status

---

# PPhat Reviewer (GitHub App)

The same Worker also serves the **PPhat Reviewer** GitHub App at `POST /github-app`. It reviews pull requests with Claude (Opus 5.5) and posts inline review comments. Every other POST path keeps the deploy-hook behavior described above.

### What it does

- **Reviews automatically** when a PR is opened, reopened, pushed to, or marked ready for review. Draft PRs are skipped.
- **Reviews on request** when a repo owner, member or collaborator comments `/review` or `@pphat-reviewer` (text after it goes to Claude, e.g. `/review focus on auth`). The bot reacts 👀.
- Posts one review: a summary, plus inline comments tagged 🔴 critical, 🟠 major, 🟡 minor or ⚪ nit, often with ` ```suggestion ` fixes.
- Skips lockfiles, generated and minified files, deleted files and binaries. Large diffs are capped at `MAX_DIFF_CHARS`, and the summary lists every file that wasn't reviewed.
- Reads optional per-repo guidelines from `.github/pphat-reviewer.md` on the base branch ([example](examples/pphat-reviewer.md)).

```
GitHub App ──► POST /github-app ──► verify signature ──► Queue "pphat-reviews"
                                                              │
                        GitHub review ◄── Claude review ◄── queue consumer
```

The webhook only enqueues: GitHub needs a reply within 10 seconds, and a review takes longer. Code lives in [src/reviewer/](src/reviewer/).

### Setup

1. **GitHub App settings** (Developer settings → GitHub Apps → PPhat Reviewer):
   - Webhook URL: `https://<your-worker>/github-app`
   - Webhook secret: a new random value (not the repository webhook secret)
   - Repository permissions: Pull requests read & write, Contents read-only, Issues read & write, Metadata read-only
   - Events: Pull request, Issue comment
   - Generate a private key, then convert it to PKCS#8 (Workers' WebCrypto needs it):
     ```sh
     openssl pkcs8 -topk8 -inform PEM -outform PEM -nocrypt -in pphat-reviewer.private-key.pem -out private-key-pkcs8.key
     ```
2. **Cloudflare** (Queues require the Workers Paid plan):
   ```sh
   npm install
   npx wrangler queues create pphat-reviews
   npx wrangler queues create pphat-reviews-dlq
   # put the App ID in wrangler.jsonc → vars.GITHUB_APP_ID, then:
   npx wrangler secret put GITHUB_APP_WEBHOOK_SECRET
   npx wrangler secret put ANTHROPIC_API_KEY
   npx wrangler secret put GITHUB_PRIVATE_KEY < private-key-pkcs8.key
   npm run deploy
   ```
3. Install the App on your repositories and open a PR.

### Reviewer config (`wrangler.jsonc` vars)

| Var | Default | Meaning |
|---|---|---|
| `GITHUB_APP_ID` | none | Your App ID (required) |
| `BOT_MENTION` | `@pphat-reviewer` | Mention that triggers a review; match your App's slug |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Model used for reviews |
| `CLAUDE_EFFORT` | `high` | `low`…`max`; higher is more thorough but costs more |
| `MAX_DIFF_CHARS` | `400000` | Upper bound on diff text per review (about 100k tokens) |

### Notes

- Each push re-reviews the whole PR. A typical PR costs a few cents at Opus 5.5 prices; the largest allowed diff about $0.40–$1. Remove `"synchronize"` from `AUTO_ACTIONS` in [src/reviewer/app.ts](src/reviewer/app.ts) to review only on open or `/review`.
- Automatic reviews also run on PRs from forks, so on public repos outside contributors can spend your API budget.
- PR content is treated as untrusted input; repo guidelines are read from the base branch only.
- If Claude's safety classifier declines a request, the API retries on a fallback model (beta `fallbacks: "default"`). If that also declines, the bot posts a short note instead of a review.

## Tests

```sh
npm test          # router + reviewer unit tests
npm run typecheck
```
