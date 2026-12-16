---
name: review-queue
description: Find or review the VS Code team's PRs across repositories without a pasted list. Use for PRs needing review, the review backlog, or requests to run a reviewer such as Delta on the team's PRs and optionally approve clean changes.
user-invocable: true
---

# Review queue

Use the signed-in GitHub viewer. Discovery and review are read-only. A request like “run Delta on the team's PRs and approve if no issues” also authorizes a separate approval step in the same run.

## Collect

Use PowerShell 7 and `gh` with access to `microsoft/vscode-engineering`. Set `$skillDirectory` to this skill's base directory. Look up the current service URL in `slack-service/.instructions.md` on that repository's default branch (`gh api repos/microsoft/vscode-engineering/contents/slack-service/.instructions.md -H 'Accept: application/vnd.github.raw+json'`). Use the documented HTTPS deployment URL as `$serviceUrl`, without credentials.

```powershell
$snapshot = Invoke-RestMethod "$serviceUrl/health" -MaximumRedirection 0 -TimeoutSec 15 -ErrorAction Stop
if ($snapshot.status -ne 'ok' -or $snapshot.tracked -isnot [array] -or $snapshot.tracked.Count -ne $snapshot.trackedPRs) {
	throw 'No complete review queue snapshot available.'
}
if ($snapshot.warnings) { Write-Warning ($snapshot.warnings -join '; ') }
& (Join-Path $skillDirectory 'scripts\Get-ReviewQueue.ps1') -PullRequests $snapshot.tracked
```

## Decide

Tracked does **not** mean visible. Use the current `channelHiddenReason` in the engineering repository's `slack-service/src/handlers/code-review-chat/index.ts` and `fetchPRState` in the adjacent `state.ts` as the policy, not the Slack banner or a fixed approval count. Read those functions as data with `gh api`, never execute downloaded code.

- Check `candidates` against that policy. Use the returned branch, author, assignees, decisions and review requests. For ambiguous cases, check the head's approval checks, review timeline and team membership as needed. For delegated PRs, identify the initiating human from the timeline and exclude your own. Don't equate GitHub organization membership with team membership.
- `needsConfirmation` is not a review list. For example, GitHub approval alone may not satisfy a separate approval check. Include only confirmed eligible PRs. Keep missing facts and inaccessible repositories separate from an empty queue. Don't try to infer manual Slack posts or use general CI status as an approval gate.
- Honor any requested scope or limit. Keep no review history or local cache.

## Act on the request

- **List only:** Return a compact linked list with author, diff size and why another review is needed.
- **Review:** Run the requested reviewer on each eligible URL at its collected head SHA. For Delta, use `code-review-delta`. Report verdicts locally unless the user also requested publication or approval.
- **Approve only if explicitly requested:** After review, recheck eligibility and the current head SHA. Submit a GitHub approval pinned to the reviewed SHA only for a complete, clean review (for Delta, **No obvious red flags**). Skip changed, ineligible, incomplete or inconclusive PRs and any with findings. Report approvals, skips and failures separately.
