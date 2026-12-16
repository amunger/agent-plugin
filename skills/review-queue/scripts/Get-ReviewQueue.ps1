#requires -Version 7.0
[CmdletBinding()]
param(
	[Parameter(Mandatory)]
	[AllowEmptyCollection()]
	[string[]]$PullRequests
)

$ErrorActionPreference = 'Stop'
$keys = @($PullRequests | Select-Object -Unique)
$result = @{ candidates = @(); needsConfirmation = @(); unavailable = @() }

for ($start = 0; $start -lt $keys.Count; $start += 20) {
	$batch = @($keys | Select-Object -Skip $start -First 20)
	$fields = for ($i = 0; $i -lt $batch.Count; $i++) {
		if ($batch[$i] -notmatch '^microsoft/([a-zA-Z0-9_.-]+)/([1-9][0-9]*)$') {
			throw "Invalid queue entry: $($batch[$i])"
		}
		"r${i}: repository(owner: `"microsoft`", name: `"$($Matches[1])`") { defaultBranchRef { name } pullRequest(number: $($Matches[2])) { ...pr } }"
	}
	$query = @"
{ viewer { login } $fields }
fragment pr on PullRequest {
	url title headRefOid state isDraft reviewDecision viewerDidAuthor
	additions deletions changedFiles baseRefName headRefName stack { baseRefName }
	author { login __typename } autoMergeRequest { enabledBy { login } }
	assignees(first: 20) { nodes { login } pageInfo { hasNextPage } }
	latestOpinionatedReviews(first: 50) { nodes { state author { login } viewerDidAuthor } pageInfo { hasNextPage } }
	reviewRequests(first: 20) {
		nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Team { slug } } }
		pageInfo { hasNextPage }
	}
}
"@
	$json = gh api graphql -f "query=$query"
	$response = $json | ConvertFrom-Json -AsHashtable
	if (-not $response.data.viewer.login -or ($LASTEXITCODE -ne 0 -and !$response.errors)) {
		throw 'Could not fetch the review queue with gh.'
	}
	$result.viewer = $response.data.viewer.login
	$failed = foreach ($errorItem in $response.errors) {
		if (!$errorItem.path) { throw $errorItem.message }
		$errorItem.path[0]
	}
	for ($i = 0; $i -lt $batch.Count; $i++) {
		$repo = $response.data["r$i"]
		$pr = $repo.pullRequest
		if (!$pr -or $failed -contains "r$i") {
			$result.unavailable += $batch[$i]
			continue
		}
		$reviews = $pr.latestOpinionatedReviews.nodes
		if ($pr.state -ne 'OPEN' -or $pr.isDraft -or $pr.viewerDidAuthor -or
			($reviews | Where-Object { $_.viewerDidAuthor -and $_.state -eq 'APPROVED' })) {
			continue
		}

		$entry = [ordered]@{
			url = $pr.url; head = $pr.headRefOid; title = $pr.title; author = $pr.author
			additions = $pr.additions; deletions = $pr.deletions; files = $pr.changedFiles
			base = $pr.baseRefName; defaultBranch = $repo.defaultBranchRef.name
			stackBase = $pr.stack.baseRefName; branch = $pr.headRefName
			assignees = @($pr.assignees.nodes | ForEach-Object login)
			autoMergeBy = $pr.autoMergeRequest.enabledBy.login
			decision = $pr.reviewDecision; reviews = $reviews
			requests = @($pr.reviewRequests.nodes | ForEach-Object requestedReviewer)
			incomplete = $pr.assignees.pageInfo.hasNextPage -or $pr.latestOpinionatedReviews.pageInfo.hasNextPage -or $pr.reviewRequests.pageInfo.hasNextPage
		}
		if ($entry.incomplete -or $entry.decision -ne 'REVIEW_REQUIRED' -or !$entry.author.login -or
			$entry.author.__typename -ne 'User' -or $entry.requests.Count -or $entry.base -ne $entry.defaultBranch -or
			($reviews | Where-Object { $_.state -eq 'CHANGES_REQUESTED' })) {
			$result.needsConfirmation += $entry
		} else {
			$result.candidates += $entry
		}
	}
}
$result | ConvertTo-Json -Depth 8
