import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPR, parsePR } from '../github.mjs';
import { startPanel } from '../server.mjs';

const pr = parsePR('https://github.com/example/project/pull/123');

function page(head, contexts) {
	return {
		headRefOid: head,
		commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts } } }] },
		recent: { nodes: [] }, reviews: { nodes: [] }, comments: { nodes: [] },
	};
}

test('checks on later pages count even after the last review thread', async () => {
	const data = await loadPR(pr, async (_, checks, threads, first) => {
		if (first) {
			return {
				...page('abc', {
					nodes: [{ name: 'build', conclusion: 'SUCCESS' }],
					pageInfo: { hasNextPage: true, endCursor: 'next' },
				}),
				reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
			};
		}
		assert.equal(checks, 'next');
		assert.equal(threads, null);
		return page('abc', {
			nodes: [{ context: 'review', state: 'PENDING' }, { name: 'test', conclusion: 'FAILURE' }],
			pageInfo: { hasNextPage: false },
		});
	});
	assert.deepEqual(data.counts, { passed: 1, pending: 1, failed: 1, skipped: 0 });
});

test('a head change during pagination cannot replace the last good snapshot', async t => {
	let head = 'abc';
	const panel = await startPanel(pr, () => {}, target => loadPR(target, async (_, _checks, _threads, first) =>
		page(first ? 'abc' : head, { nodes: [], pageInfo: { hasNextPage: first, endCursor: 'next' } })));
	t.after(() => panel.close());
	await panel.refresh();
	head = 'def';
	await assert.rejects(panel.refresh(), /branch changed/);
	assert.equal(panel.summary().head, 'abc');
	assert.match(panel.summary().error, /branch changed/);
});
