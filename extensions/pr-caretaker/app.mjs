const $ = id => document.getElementById(id);
const el = (tag, text, className = '') => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
};
const when = value => new Date(value).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
const human = value => value?.toLowerCase().replaceAll('_', ' ') || 'unknown';
function link(text, url) {
    if (!url || !/^https:\/\/github\.com\//i.test(url)) return el('span', text);
    const node = el('a', text);
    node.href = url;
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
}
function row(label, value, tone = 'neutral') {
    const line = el('div', '', 'row');
    line.append(label, el('span', value, tone));
    return line;
}

let data, paused = false, busy = false, filter = 'Attention';
const interval = 90000;
const groups = ['failed', 'pending', 'passed', 'skipped'];
const needsAttention = c => c.group === 'failed' || c.group === 'pending';
function showChecks() {
    $('totals').replaceChildren();
    for (const group of groups) {
        const n = data.counts[group];
        $('totals').append(el('span', `${n} ${group}`, group));
    }
    $('checkSummary').textContent = `Checks (${data.checks.length})`;
    const selected = data.checks.filter(c => filter === 'All' ||
        (filter === 'Required' ? c.required : needsAttention(c)));
    selected.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || a.name.localeCompare(b.name));
    $('checks').replaceChildren(...selected.map(c =>
        row(link(c.name, c.url), `${c.required ? 'Required · ' : ''}${human(c.result)}`, c.group)));
    if (!selected.length) $('checks').append(el('p', filter === 'Required'
        ? 'No checks flagged as required by GitHub.' : 'No matching checks.'));
    for (const button of $('filters').children) {
        button.setAttribute('aria-pressed', String(button.textContent === filter));
    }
}
for (const name of ['Attention', 'Required', 'All']) {
    const button = el('button', name);
    button.onclick = () => { filter = name; showChecks(); };
    $('filters').append(button);
}

function disclosure(title, subtitle, key, opened) {
    const detail = el('details', '');
    detail.dataset.key = key;
    detail.open = opened.has(key);
    const summary = el('summary', title);
    summary.append(el('small', subtitle));
    detail.append(summary);
    return detail;
}
function renderPR(pr) {
    const opened = new Set([...document.querySelectorAll('details[open][data-key]')].map(d => d.dataset.key));
    const first = !data;
    data = pr;
    const { counts, threads, mergeable, mergeStateStatus, reviewDecision, state } = pr;
    const open = threads.filter(t => !t.resolved).length;
    const conflict = mergeable === 'CONFLICTING' || mergeStateStatus === 'DIRTY';
    $('pr').textContent = `${pr.owner}/${pr.repo} #${pr.number} ↗`;
    $('pr').href = pr.url;
    $('checksLink').href = `${pr.url}/checks`;
    $('phase').textContent = pr.isDraft && state === 'OPEN' ? 'DRAFT' : state;
    $('title').textContent = pr.title;
    $('branch').textContent = `${pr.headRefName} → ${pr.baseRefName} · ${pr.headRefOid.slice(0, 8)}`;
    const issues = [];
    if (conflict) issues.push('Merge conflict');
    if (counts.failed) issues.push(`${counts.failed} failed check${counts.failed === 1 ? '' : 's'}`);
    if (open) issues.push(`${open} open thread${open === 1 ? '' : 's'}`);
    if (reviewDecision === 'CHANGES_REQUESTED') issues.push('Changes requested');
    const [message, tone] = state !== 'OPEN' ? [`PR ${human(state)} · refresh stopped`, 'neutral']
        : issues.length ? [issues.join(' · '), 'failed']
        : counts.pending ? ['Waiting for checks', 'pending']
        : mergeStateStatus === 'BEHIND' ? ['Branch is behind the base', 'pending']
        : pr.isDraft ? ['Draft · not yet in review', 'neutral']
        : reviewDecision === 'REVIEW_REQUIRED' ? ['Waiting for review', 'pending']
        : mergeStateStatus === 'CLEAN' && mergeable === 'MERGEABLE' ? ['No merge blockers reported', 'passed']
        : [`GitHub merge status: ${human(mergeStateStatus)}`, 'pending'];
    $('verdict').textContent = message;
    $('verdict').className = tone;
    showChecks();
    if (first && counts.failed) $('checkList').open = true;
    $('gates').replaceChildren(
        row('Threads', `${open} open · ${threads.length - open} resolved`, open ? 'pending' : 'passed'),
        row('Review', reviewDecision ? human(reviewDecision) : 'Not reported'),
        row('Branch', conflict ? 'Conflicts' : mergeable === 'MERGEABLE' ? 'No conflicts' : 'Checking', conflict ? 'failed' : 'neutral'),
        row('Merge', human(mergeStateStatus)),
    );
    $('threads').replaceChildren();
    $('past').replaceChildren();
    $('resolved').hidden = threads.length === open;
    $('resolvedCount').textContent = `Resolved threads (${threads.length - open})`;
    for (const t of [...threads].reverse()) {
        const { first: comment, reply } = t;
        const [headline, ...body] = comment.bodyText.split('\n');
        const item = disclosure(headline || 'Review comment',
            `${t.outdated ? 'Outdated · ' : ''}${t.path}${t.line ? `:${t.line}` : ''} · ${comment.author?.login || 'Reviewer'}`,
            comment.url, opened);
        if (body.length) item.append(el('div', body.join('\n').trim(), 'body'));
        if (reply) item.append(el('p', `Latest reply · ${reply.author?.login || 'Contributor'}`), el('div', reply.bodyText, 'body'));
        item.append(link('View discussion ↗', comment.url));
        $(t.resolved ? 'past' : 'threads').append(item);
    }
    $('activity').replaceChildren(...pr.activity.map(entry => {
        const item = disclosure(entry.title || entry.type,
            `${entry.type} · ${entry.author || 'GitHub'} · ${when(entry.date)}`, entry.url, opened);
        if (entry.text) item.append(el('div', entry.text, 'body'));
        item.append(link('View on GitHub ↗', entry.url));
        return item;
    }));
    $('dashboard').hidden = false;
}

function showSettings(settings) {
    const active = settings && (settings.addressReviews || settings.fixCI ||
        settings.resolveConflicts || settings.markReady || settings.merge !== 'never');
    const maintained = settings?.addressReviews && settings.fixCI && settings.resolveConflicts;
    const closed = data?.state !== 'OPEN';
    $('maintain').hidden = closed || (maintained && !settings.markReady && settings.merge === 'never');
    $('unchanged').hidden = closed || (maintained && !settings.markReady && settings.merge === 'ifUnchanged');
    $('merge').hidden = closed || (maintained && settings.markReady && settings.merge === 'always');
    $('disable').hidden = !!settings && !active;
    $('mode').textContent = !settings ? '· Unknown' : active ? '· On' : '· Off';
    $('snapshot').textContent = settings ? `Snapshot · ${when(settings.observed)}` : 'Not synced';
    $('settings').replaceChildren();
    if (!settings) return;
    for (const [key, label] of Object.entries({ addressReviews: 'Address reviews', fixCI: 'Fix CI',
        resolveConflicts: 'Update branch', markReady: 'Mark ready', merge: 'Merge automatically' })) {
        const on = key === 'merge' ? settings.merge !== 'never' : settings[key];
        const value = settings[key] === 'ifUnchanged' ? 'If unchanged' : on ? 'On' : 'Off';
        $('settings').append(el('span', `${label}: ${value}`, on ? 'passed' : 'neutral'));
    }
}
const requests = {
    maintain: () => 'Enable Agent Merge for reviews, CI fixes and branch updates only. Turn off automatic mark-ready and automatic merging.',
    unchanged: () => `First verify the PR head is still ${data.headRefOid}. If it differs, stop and ask me without changing settings. Otherwise enable Agent Merge for reviews, CI fixes and branch updates, with automatic mark-ready off and merge set to When Not Changed (ifUnchanged). Only merge this revision when eligible. Do not re-enable merging after changes without asking me.`,
    merge: () => 'Take ownership of getting this PR merged. Enable Agent Merge to address reviews, fix CI, update the branch, automatically mark ready and merge when eligible, including after updates (merge: always). Escalate substantive design decisions or changes in scope to me.',
    sync: () => 'Read the current Agent Merge settings without changing them.',
    disable: () => 'Disable all Agent Merge automation for this PR.',
};
for (const [id, instruction] of Object.entries(requests)) {
    const button = $(id);
    button.onclick = async () => {
        const prompt = `For ${data.url}: ${instruction()} Open PR Caretaker and use get_artifact_status to sync the five settings via record_automation.`;
        const field = $('manual');
        field.hidden = true;
        $('copied').textContent = '';
        try {
            await navigator.clipboard.writeText(prompt);
        } catch {
            field.value = prompt;
            field.hidden = false;
            field.select();
            if (!document.execCommand('copy')) {
                $('copied').textContent = 'Clipboard unavailable. Copy the selected prompt manually.';
                return;
            }
            field.hidden = true;
            button.focus();
        }
        $('copied').textContent = `${button.textContent} copied · paste in parent chat`;
    };
}

function status() {
    const watching = !paused && data?.state === 'OPEN';
    $('pause').disabled = data?.state !== 'OPEN';
    $('pause').textContent = paused ? 'Resume' : 'Pause';
    $('clock').textContent = busy ? 'Checking GitHub…' : [
        !data ? 'Not connected' : paused ? 'Refresh paused' : watching ? 'Auto-refresh 90s' : 'Refresh stopped',
        data && `Checked ${when(data.updated)}`,
    ].filter(Boolean).join(' · ');
}
async function read(refresh) {
    if (busy) return;
    busy = true;
    status();
    $('refresh').disabled = true;
    try {
        const res = await fetch(refresh ? '/refresh' : '/state', {
            method: refresh ? 'POST' : 'GET', headers: { 'X-Caretaker': 'panel' },
        });
        const result = await res.json();
        if (result.data && data?.updated !== result.data.updated) renderPR(result.data);
        showSettings(result.automation);
        if (!res.ok || result.error) throw new Error(result.error || `HTTP ${res.status}`);
        $('error').hidden = true;
    } catch (error) {
        $('error').textContent = `${data ? 'Showing previous data. ' : ''}${error.message}`;
        $('error').hidden = false;
    } finally {
        busy = false;
        $('refresh').disabled = false;
        status();
    }
}
$('refresh').onclick = () => read(true);
$('pause').onclick = () => {
    paused = !paused;
    status();
    if (!paused) read(true);
};
let nextRefresh = 0;
function tick() {
    if (document.hidden || paused || busy) return;
    const now = Date.now();
    const due = data?.state === 'OPEN' && now >= nextRefresh && now - Date.parse(data.updated) >= interval;
    if (due) nextRefresh = now + interval;
    read(due);
}
document.addEventListener('visibilitychange', tick);
setInterval(tick, 10000);
read(false);
