import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startTodoServer } from '../server.mjs';
import { createTodoStore, resolveListKey, STORAGE_FORMAT, STORAGE_VERSION, StoreError } from '../store.mjs';

const EXT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function withTempDir(fn) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'todo-canvas-test-'));
	try {
		await fn(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

test('extension.json is valid request-driven canvas manifest', async () => {
	const raw = await fs.readFile(path.join(EXT_DIR, 'extension.json'), 'utf8');
	const manifest = JSON.parse(raw);
	assert.equal(manifest.version, 1);
	assert.equal(manifest.initialization, 'module');
	assert.equal(manifest.canvases.length, 1);
	const [canvas] = manifest.canvases;
	assert.equal(canvas.id, 'agent-plugin-todo-list');
	assert.deepEqual(
		canvas.actions.map((a) => a.name),
		['list_items', 'add_item', 'remove_item', 'update_item', 'clear_completed'],
	);
});

test('default lists follow a resumed session, not the worktree; legacy lists remain opt-in', async () => {
	await withTempDir(async (baseDir) => {
		const store = createTodoStore({ baseDir });
		const worktree = path.join(baseDir, 'worktree');
		const open = { input: {}, sessionId: 'session-A', workingDirectory: worktree };
		await store.addItem(worktree, { text: 'Legacy shared task' });
		const key = resolveListKey(open);
		assert.deepEqual((await store.list(key)).items, []);
		await store.addItem(key, { text: 'Private task' });
		await store.updateNotes(key, { notes: 'Session notes' });

		const reopened = createTodoStore({ baseDir });
		const resumed = await reopened.list(resolveListKey({ ...open, workingDirectory: baseDir }));
		assert.deepEqual(resumed.items.map(item => item.text), ['Private task']);
		assert.equal(resumed.notes, 'Session notes');
		const separate = await reopened.list(resolveListKey({ ...open, sessionId: 'session-B' }));
		assert.deepEqual(separate.items, []);
		assert.equal(separate.notes, '');
		for (const sessionId of ['session-A', 'session-B']) {
			const shared = await reopened.list(resolveListKey({ input: { workspace: worktree }, sessionId }));
			assert.deepEqual(shared.items.map(item => item.text), ['Legacy shared task']);
		}
	});
});

test('an absent session ID cannot silently select a shared list', () => {
	assert.throws(() => resolveListKey({ workingDirectory: '/repo' }), { code: 'MISSING_SESSION_ID' });
	assert.equal(resolveListKey({ input: { workspace: 'release' } }), 'release');
});

test('completion cascades, survives moves and reloads, and clearing preserves unfinished work', async () => {
	await withTempDir(async (baseDir) => {
		const store = createTodoStore({ baseDir });
		const key = 'completion';
		const { added: group } = await store.addItem(key, { text: 'Group', subitems: ['A', 'B'] });
		const { added: other } = await store.addItem(key, { text: 'Other' });
		await store.updateItem(key, group.id, { completed: true });
		let state = await createTodoStore({ baseDir }).list(key);
		assert.ok(state.items[0].completed);
		assert.ok(state.items[0].children.every((child) => child.completed));
		await store.updateItem(key, group.children[0].id, { completed: false });
		state = await store.list(key);
		assert.equal(state.items[0].completed, false);
		await store.moveItem(key, group.children[1].id, { parentId: other.id });
		state = (await store.clearCompleted(key)).state;
		assert.equal(state.items.length, 2);
		assert.equal(state.items[0].children.length, 1);
		assert.equal(state.items[1].children, undefined);
		await store.updateItem(key, group.id, { completed: true });
		await store.addItem(key, { text: 'New work', parentId: group.id });
		assert.equal((await store.list(key)).items[0].completed, false);
		await assert.rejects(() => store.updateItem(key, group.id, { completed: 'yes' }), { code: 'INVALID_INPUT' });
		await store.updateItem(key, group.id, { completed: true });
		state = (await store.clearCompleted(key)).state;
		assert.deepEqual(state.items.map((item) => item.id), [other.id]);
	});
});

test('legacy documents load with incomplete items and empty notes; notes preserve whitespace and workspace isolation', async () => {
	await withTempDir(async (baseDir) => {
		const store = createTodoStore({ baseDir });
		const { added } = await store.addItem('legacy', { text: 'Old task' });
		const file = store.filePathFor('legacy');
		const raw = JSON.parse(await fs.readFile(file, 'utf8'));
		delete raw.items[0].completed;
		delete raw.notes;
		await fs.writeFile(file, JSON.stringify(raw));
		const legacy = await store.list('legacy');
		assert.equal(legacy.items[0].completed, false);
		assert.equal(legacy.notes, '');
		const notes = '  Draft\n\nNext line  ';
		await Promise.all([
			store.updateNotes('legacy', { notes }),
			store.updateItem('legacy', added.id, { text: 'Renamed' }),
		]);
		assert.equal((await createTodoStore({ baseDir }).list('legacy')).notes, notes);
		assert.equal((await store.list('other')).notes, '');
		await store.updateNotes('legacy', { notes: '' });
		assert.equal((await store.list('legacy')).notes, '');
		await assert.rejects(() => store.updateNotes('legacy', { notes: null }), { code: 'INVALID_INPUT' });
		raw.notes = 1;
		await fs.writeFile(file, JSON.stringify(raw));
		await assert.rejects(() => store.list('legacy'), { code: 'CORRUPT_DATA' });
	});
});

test('HTTP completion, clear completed and notes endpoints persist changes and reject invalid input', async () => {
	await withTempDir(async (baseDir) => {
		const store = createTodoStore({ baseDir });
		const srv = await startTodoServer({ getListKey: () => 'http-completion', store });
		try {
			const { added } = await store.addItem('http-completion', { text: 'Done' });
			const patch = await fetch(`${srv.url}api/items/${added.id}`, {
				method: 'PATCH', body: JSON.stringify({ completed: true }),
			});
			assert.equal(patch.status, 200);
			assert.equal((await patch.json()).updated.completed, true);
			const notes = await fetch(`${srv.url}api/notes`, {
				method: 'PUT', body: JSON.stringify({ notes: 'A\nB' }),
			});
			assert.equal(notes.status, 200);
			assert.equal((await notes.json()).state.notes, 'A\nB');
			const invalid = await fetch(`${srv.url}api/notes`, {
				method: 'PUT', body: JSON.stringify({ notes: 42 }),
			});
			assert.equal(invalid.status, 400);
			const cleared = await fetch(`${srv.url}api/clear-completed`, { method: 'POST' });
			assert.equal(cleared.status, 200);
			const state = (await cleared.json()).state;
			assert.deepEqual(state.items, []);
			assert.equal(state.notes, 'A\nB');
		} finally {
			await srv.close();
		}
	});
});

test('store supports adding items, grouped subitems, promoting an item to a group, and removing items', async () => {
	await withTempDir(async (baseDir) => {
		const store = createTodoStore({ baseDir });
		const key = 'C:\\work\\repo-a';

		const initial = await store.list(key);
		assert.deepEqual(initial.items, []);

		const first = await store.addItem(key, { text: 'Review telemetry PR' });
		assert.equal(first.state.items.length, 1);
		assert.equal(first.added.text, 'Review telemetry PR');

		const grouped = await store.addItem(key, {
			text: 'Release prep',
			subitems: ['Bump version', 'Check README'],
		});
		assert.equal(grouped.state.items.length, 2);
		assert.equal(grouped.added.children.length, 2);

		// Promote a leaf item to a group by attaching a subitem.
		const child = await store.addItem(key, {
			text: 'Check Kusto query',
			parentId: first.added.id,
		});
		const afterPromote = await store.list(key);
		assert.equal(afterPromote.items[0].children.length, 1);
		assert.equal(afterPromote.items[0].children[0].id, child.added.id);

		// Reject nesting subitems under a subitem.
		await assert.rejects(
			() => store.addItem(key, { text: 'Too deep', parentId: child.added.id }),
			(err) => err instanceof StoreError && err.code === 'INVALID_PARENT',
		);

		// Remove the single subitem -> parent reverts to a leaf item.
		await store.removeItem(key, child.added.id);
		const afterSubRemove = await store.list(key);
		assert.equal(afterSubRemove.items[0].children, undefined);

		// Remove the group -> removes group and its subitems.
		await store.removeItem(key, grouped.added.id);
		const afterGroupRemove = await store.list(key);
		assert.equal(afterGroupRemove.items.length, 1);
		assert.equal(afterGroupRemove.items[0].id, first.added.id);
	});
});

test('store isolates different workspaces and refuses to overwrite corrupt files', async () => {
	await withTempDir(async (baseDir) => {
		const store = createTodoStore({ baseDir });
		await store.addItem('C:\\work\\repo-a', { text: 'Repo A task' });
		await store.addItem('C:\\work\\repo-b', { text: 'Repo B task' });

		const listA = await store.list('C:\\work\\repo-a');
		const listB = await store.list('C:\\work\\repo-b');
		assert.deepEqual(listA.items.map((i) => i.text), ['Repo A task']);
		assert.deepEqual(listB.items.map((i) => i.text), ['Repo B task']);

		// Corrupt repo-a file with an unknown format marker and verify it is not overwritten.
		const fileA = store.filePathFor('C:\\work\\repo-a');
		const badContent = JSON.stringify({ format: 'other-format', version: STORAGE_VERSION, items: [] });
		await fs.writeFile(fileA, badContent, 'utf8');

		await assert.rejects(
			() => store.list('C:\\work\\repo-a'),
			(err) => err instanceof StoreError && err.code === 'CORRUPT_DATA',
		);
		await assert.rejects(
			() => store.addItem('C:\\work\\repo-a', { text: 'Should fail' }),
			(err) => err instanceof StoreError && err.code === 'CORRUPT_DATA',
		);
		assert.equal(await fs.readFile(fileA, 'utf8'), badContent);

		// Verify valid format marker is written on normal files.
		const fileB = store.filePathFor('C:\\work\\repo-b');
		const parsedB = JSON.parse(await fs.readFile(fileB, 'utf8'));
		assert.equal(parsedB.format, STORAGE_FORMAT);
		assert.equal(parsedB.version, STORAGE_VERSION);
	});
});

test('HTTP server serves UI and CRUD endpoints on loopback', async () => {
	await withTempDir(async (baseDir) => {
		const store = createTodoStore({ baseDir });
		const srv = await startTodoServer({
			getListKey: () => 'test-workspace',
			store,
		});

		try {
			const htmlRes = await fetch(srv.url);
			assert.equal(htmlRes.status, 200);
			assert.match(await htmlRes.text(), /id="todo-list"/);

			const addRes = await fetch(`${srv.url}api/items`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text: 'Ship canvas', subitems: ['Verify reload'] }),
			});
			assert.equal(addRes.status, 201);
			const added = await addRes.json();
			assert.equal(added.added.children.length, 1);

			const listRes = await fetch(`${srv.url}api/items`);
			assert.equal(listRes.status, 200);
			const listed = await listRes.json();
			assert.equal(listed.items.length, 1);

			const delRes = await fetch(`${srv.url}api/items/${encodeURIComponent(added.added.id)}`, {
				method: 'DELETE',
			});
			assert.equal(delRes.status, 200);
			const afterDel = await delRes.json();
			assert.equal(afterDel.state.items.length, 0);
		} finally {
			await srv.close();
		}
	});
});

test('store supports inline editing and moving items into and out of groups', async () => {
	await withTempDir(async (baseDir) => {
		const store = createTodoStore({ baseDir });
		const key = 'C:\\work\\repo-c';

		const a = await store.addItem(key, { text: 'Parent task' });
		const b = await store.addItem(key, { text: 'Loose item' });
		const c = await store.addItem(key, { text: 'Other group', subitems: ['Existing child'] });

		// Inline edit top-level item.
		const editedA = await store.updateItem(key, a.added.id, { text: 'Renamed parent' });
		assert.equal(editedA.updated.text, 'Renamed parent');

		// Move loose item into Parent task -> becomes a subitem.
		const moved = await store.moveItem(key, b.added.id, { parentId: a.added.id });
		assert.equal(moved.state.items.length, 2);
		assert.equal(moved.state.items[0].children.length, 1);
		assert.equal(moved.state.items[0].children[0].id, b.added.id);

		// Inline edit subitem.
		const editedB = await store.updateItem(key, b.added.id, { text: 'Renamed child' });
		assert.equal(editedB.updated.text, 'Renamed child');

		// Reject moving a group that has children into another item.
		await assert.rejects(
			() => store.moveItem(key, c.added.id, { parentId: a.added.id }),
			(err) => err instanceof StoreError && err.code === 'INVALID_MOVE',
		);

		// Reject moving an item into itself.
		await assert.rejects(
			() => store.moveItem(key, a.added.id, { parentId: a.added.id }),
			(err) => err instanceof StoreError && err.code === 'INVALID_MOVE',
		);

		// Move subitem between groups.
		const movedBetween = await store.moveItem(key, b.added.id, { parentId: c.added.id });
		assert.equal(movedBetween.state.items[0].children, undefined);
		assert.equal(movedBetween.state.items[1].children.length, 2);

		// Promote subitem back to top-level.
		const promoted = await store.moveItem(key, b.added.id, { parentId: null });
		assert.equal(promoted.state.items.length, 3);
		assert.equal(promoted.state.items[2].id, b.added.id);
	});
});

test('HTTP server supports PATCH rename and POST move', async () => {
	await withTempDir(async (baseDir) => {
		const store = createTodoStore({ baseDir });
		const srv = await startTodoServer({
			getListKey: () => 'test-http-move',
			store,
		});

		try {
			const resA = await fetch(`${srv.url}api/items`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text: 'Group A' }),
			});
			const itemA = (await resA.json()).added;

			const resB = await fetch(`${srv.url}api/items`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text: 'Task B' }),
			});
			const itemB = (await resB.json()).added;

			const patchRes = await fetch(`${srv.url}api/items/${encodeURIComponent(itemB.id)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text: 'Task B edited' }),
			});
			assert.equal(patchRes.status, 200);
			const patched = await patchRes.json();
			assert.equal(patched.updated.text, 'Task B edited');

			const moveRes = await fetch(`${srv.url}api/items/${encodeURIComponent(itemB.id)}/move`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ parentId: itemA.id }),
			});
			assert.equal(moveRes.status, 200);
			const moved = await moveRes.json();
			assert.equal(moved.state.items.length, 1);
			assert.equal(moved.state.items[0].children[0].text, 'Task B edited');
		} finally {
			await srv.close();
		}
	});
});
