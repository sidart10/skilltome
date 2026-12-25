# Skilltome Email & Alert Notification Paths

## 1. Transactional User Email

**Skilltome sends zero transactional user emails.** Production sign-in is GitHub/Google OAuth only (`ALLOW_EMAIL_PASSWORD` unset), with no signup verification, password-reset, digest, or marketing mailers inside `apps/web` or `apps/mcp-worker`.

## 2. Operational Alert Path (`dispatchCriticalAlert`)

The only outbound email code in the repository lives in `apps/mcp-worker/src/scheduler.js:395-505` (`dispatchCriticalAlert`):

1. **GitHub-first (always active when `GITHUB_ISSUES_TOKEN` or `GITHUB_DISPATCH_TOKEN` is set):**
   - Opens or updates an existing open issue on `GITHUB_DISPATCH_REPO` (default `sidart10/skilltome`) labeled `priority:critical` (`severity === 'critical'`) or `drift-hold` (warnings).
   - Deduplicates by matching exact issue title against open non-PR issues with that label.
2. **AgentMail email hook (strictly disabled by default):**
   - Fires **only** when all 5 conditions hold: `env.AGENTMAIL_ALERTS_ENABLED === 'true'`, `event.severity === 'critical'`, `env.AGENTMAIL_API_KEY`, `env.AGENTMAIL_INBOX_ID`, and `env.ALERT_EMAIL_TO`.
   - Calls `POST https://api.agentmail.to/v0/inboxes/<inbox>/messages/send` with plain-text `subject` and `text`.

| Control | Implementation (`scheduler.js`) |
|---|---|
| Input sanitization | `stripHeaderControls` strips CR/LF and control characters; subject capped at `120` chars, body capped at `4,000` chars. |
| Timeout & retries | `AbortSignal.timeout(10_000)`; **zero automatic retries** (errors return `error:<status>` / `error:<message>`). |
| Failure visibility | Returned status (`created`, `updated:#N`, `sent`, `skipped`, `disabled`, or `error:...`) is recorded in D1 `scheduler_runs.summary_json`. |

## 3. Inbound Support & Privacy Mailbox

- `hello@skilltome.xyz` (hosted on AgentMail) receives voluntary support, privacy, and account-deletion inquiries referenced on `/privacy`, `/terms`, and `/links`.
