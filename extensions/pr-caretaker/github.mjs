import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export function parsePR(url) {
    const match = typeof url === 'string' && /^https:\/\/github\.com\/([a-z0-9-]{1,39})\/([\w.-]{1,100})\/pull\/([1-9]\d{0,9})\/?$/i.exec(url);
    if (!match || ['.', '..'].includes(match[2]) || Number(match[3]) > 2147483647) {
        throw new Error('Expected https://github.com/owner/repo/pull/number.');
    }
    const [, owner, repo, number] = match;
    return { owner, repo, number: Number(number), url: `https://github.com/${owner}/${repo}/pull/${number}` };
}

const query = `query($owner:String!, $repo:String!, $number:Int!, $checks:String, $threads:String,
                   $moreChecks:Boolean!, $moreThreads:Boolean!, $first:Boolean!) {
  repository(owner:$owner, name:$repo) {
    pullRequest(number:$number) {
      title state isDraft headRefOid headRefName baseRefName mergeable mergeStateStatus reviewDecision
      reviewThreads(first:100, after:$threads) @include(if:$moreThreads) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved isOutdated path line
          comments(first:1) { nodes { url bodyText author { login } createdAt } }
          latest:comments(last:1) { nodes { url bodyText author { login } createdAt } }
        }
      }
      recent:commits(last:12) @include(if:$first) {
        nodes { commit { url messageHeadline messageBody committedDate author { user { login } } } }
      }
      reviews(last:12) @include(if:$first) {
        nodes { url state submittedAt bodyText author { login } }
      }
      comments(last:12) @include(if:$first) {
        nodes { url createdAt bodyText author { login } }
      }
      commits(last:1) @include(if:$moreChecks) {
        nodes { commit { oid statusCheckRollup { state contexts(first:100, after:$checks) {
          pageInfo { hasNextPage endCursor }
          nodes {
            ... on CheckRun { name status conclusion detailsUrl isRequired(pullRequestNumber:$number) }
            ... on StatusContext { context state targetUrl isRequired(pullRequestNumber:$number) }
          }
        } } } }
      }
    }
  }
}`;

async function page(pr, checks, threads, first) {
    const args = ['api', '--hostname', 'github.com', 'graphql', '-f', `query=${query}`,
        '-f', `owner=${pr.owner}`, '-f', `repo=${pr.repo}`, '-F', `number=${pr.number}`,
        '-F', `first=${first}`, '-F', `moreChecks=${first || !!checks}`, '-F', `moreThreads=${first || !!threads}`];
    if (checks) args.push('-f', `checks=${checks}`);
    if (threads) args.push('-f', `threads=${threads}`);
    let stdout;
    try {
        ({ stdout } = await run('gh', args, {
            windowsHide: true, timeout: 20000, maxBuffer: 16 * 1024 * 1024,
            env: { ...process.env, GH_PROMPT_DISABLED: '1' },
        }));
    } catch (error) {
        if (error.code === 'ENOENT') throw new Error('GitHub CLI (gh) was not found on this host.');
        if (error.killed) throw new Error('GitHub did not respond within 20 seconds. Try again.');
        throw new Error(`GitHub CLI: ${error.stderr?.trim().slice(0, 300) || 'Check gh auth status and repository access.'}`);
    }
    const result = JSON.parse(stdout);
    if (result.errors?.length) throw new Error(result.errors[0].message);
    const data = result.data?.repository?.pullRequest;
    if (!data) throw new Error('PR not found or access denied.');
    return data;
}

function check(row) {
    const result = row.conclusion || row.state || row.status;
    const group = ['SUCCESS', 'NEUTRAL'].includes(result) ? 'passed'
        : result === 'SKIPPED' ? 'skipped'
        : ['QUEUED', 'WAITING', 'PENDING', 'IN_PROGRESS', 'REQUESTED', 'EXPECTED'].includes(result) ? 'pending'
        : 'failed';
    return { name: row.name || row.context, result, group, required: row.isRequired, url: row.detailsUrl || row.targetUrl };
}

function activity(data) {
    const entries = [];
    for (const { commit } of data.recent.nodes) {
        entries.push({ type: 'Commit', title: commit.messageHeadline, text: commit.messageBody,
            date: commit.committedDate, author: commit.author?.user?.login, url: commit.url });
    }
    for (const review of data.reviews.nodes) {
        if (!review.submittedAt || (!review.bodyText && review.state === 'COMMENTED')) continue;
        entries.push({ type: 'Review', title: review.state.replaceAll('_', ' '), text: review.bodyText,
            date: review.submittedAt, author: review.author?.login, url: review.url });
    }
    for (const comment of data.comments.nodes) {
        entries.push({ type: 'Comment', title: comment.bodyText.split('\n')[0].slice(0, 120), text: comment.bodyText,
            date: comment.createdAt, author: comment.author?.login, url: comment.url });
    }
    return entries.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 16);
}

export async function loadPR(pr, fetchPage = page) {
    let data, checksCursor, threadsCursor, rollup;
    const checks = [], threads = [];
    do {
        const current = await fetchPage(pr, checksCursor, threadsCursor, !data);
        data ??= current;
        if (current.headRefOid !== data.headRefOid) throw new Error('The branch changed during refresh. Check again.');
        const head = current.commits?.nodes[0]?.commit;
        if (head && head.oid !== data.headRefOid) throw new Error('Waiting for checks on the latest commit.');
        rollup ??= head?.statusCheckRollup?.state;
        const contexts = head?.statusCheckRollup?.contexts;
        checks.push(...(contexts?.nodes ?? []).map(check));
        for (const item of current.reviewThreads?.nodes ?? []) {
            const first = item.comments.nodes[0], last = item.latest.nodes[0];
            if (!first) throw new Error('GitHub returned an unreadable review thread.');
            threads.push({ resolved: item.isResolved, outdated: item.isOutdated, path: item.path, line: item.line,
                first, reply: last?.url !== first.url ? last : undefined });
        }
        checksCursor = contexts?.pageInfo.hasNextPage ? contexts.pageInfo.endCursor : null;
        const info = current.reviewThreads?.pageInfo;
        threadsCursor = info?.hasNextPage ? info.endCursor : null;
    } while (checksCursor || threadsCursor);
    const { title, state, headRefOid, headRefName, baseRefName, mergeable, mergeStateStatus, isDraft, reviewDecision } = data;
    const counts = { passed: 0, failed: 0, pending: 0, skipped: 0 };
    for (const row of checks) counts[row.group]++;
    return { ...pr, title, state, headRefOid, headRefName, baseRefName, mergeable, mergeStateStatus, isDraft,
        reviewDecision, rollup, counts, checks, threads, activity: activity(data), updated: new Date().toISOString() };
}
