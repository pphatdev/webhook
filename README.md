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
| `push`    | `ref === TRIGGER_BRANCH` (default `refs/heads/master`)                    | rebuild  |
| `push`    | any other ref                                                             | skipped  |
| `release` | `action === "published"` and not a draft/prerelease                       | rebuild  |
| `release` | draft, prerelease, or any other action                                    | skipped  |
| other     | any                                                                       | skipped  |

## Configuration

### `wrangler.jsonc` vars

- `TRIGGER_BRANCH` — the ref that push events must match to trigger a rebuild. Default: `refs/heads/master`.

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
wrangler dev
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
