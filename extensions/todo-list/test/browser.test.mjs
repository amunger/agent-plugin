import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { startTodoServer } from '../server.mjs';
import { createTodoStore } from '../store.mjs';

let browser;
before(async () => {
	browser = await chromium.launch(process.env.MCP_APP_BROWSER
		? { executablePath: process.env.MCP_APP_BROWSER }
		: { channel: 'msedge' });
});
after(async () => { await browser?.close(); });

async function openApp(t) {
	const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'todo-browser-test-'));
	const store = createTodoStore({ baseDir });
	const group = (await store.addItem('browser', { text: 'Group', subitems: ['Child A', 'Child B'] })).added;
	const server = await startTodoServer({ getListKey: () => 'browser', store });
	const page = await browser.newPage({ viewport: { width: 320, height: 600 } });
	t.after(async () => {
		await page.close();
		await server.close();
		await fs.rm(baseDir, { recursive: true, force: true });
	});
	await page.goto(server.url);
	await page.getByText('Child A', { exact: true }).waitFor();
	return { page, server, store, group };
}

test('dropping subitems on the input or below all items promotes them without breaking group drops', async (t) => {
	const { page, store, group } = await openApp(t);
	const handle = (text) => page.locator('.item-row')
		.filter({ has: page.getByText(text, { exact: true }) }).locator('[draggable="true"]');
	async function waitForTopLevel(text) {
		await page.waitForFunction((label) => Array.from(
			document.querySelectorAll('#todo-list > .todo-item > .item-row .item-text'),
		).some((element) => element.textContent === label), text);
	}

	await handle('Child A').dragTo(page.getByRole('textbox', { name: 'Add todo item', exact: true }));
	await waitForTopLevel('Child A');
	let state = await store.list('browser');
	assert.equal(state.items[1].id, group.children[0].id);
	assert.deepEqual(state.items[0].children.map((child) => child.text), ['Child B']);
	assert.equal(await page.locator('#add-input').inputValue(), '');

	const list = page.getByRole('list', { name: 'Todo items', exact: true });
	const box = await list.boundingBox();
	await handle('Child B').dragTo(list, { targetPosition: { x: box.width / 2, y: box.height - 60 } });
	await waitForTopLevel('Child B');
	state = await store.list('browser');
	assert.equal(state.items[0].children, undefined);
	assert.deepEqual(state.items.map((item) => item.text), ['Group', 'Child A', 'Child B']);

	await handle('Child A').dragTo(page.locator('.item-row').filter({ has: page.getByText('Group', { exact: true }) }));
	await page.locator('.subitem-list').getByText('Child A', { exact: true }).waitFor();
	state = await store.list('browser');
	assert.deepEqual(state.items.map((item) => item.text), ['Group', 'Child B']);
	assert.equal(state.items[0].children[0].id, group.children[0].id);
	assert.equal(await page.locator('.root-drop-target--active').count(), 0);
});

test('double-click edits groups and children; live updates preserve draft text and selection', async (t) => {
	const { page, server } = await openApp(t);
	await page.getByText('Child A', { exact: true }).dblclick();
	const editor = page.locator('.edit-input');
	const childRow = page.locator('.item-row').filter({ has: editor });
	assert.equal(await childRow.locator('input[type="checkbox"]').count(), 0);
	assert.equal(await childRow.getByRole('button', { name: /^Remove / }).count(), 0);
	await editor.fill('Draft child');
	await editor.evaluate((input) => input.setSelectionRange(2, 4));
	const added = await page.request.post(`${server.url}api/items`, { data: { text: 'Agent update' } });
	const { added: item } = await added.json();
	await page.request.patch(`${server.url}api/items/${item.id}`, { data: { completed: true } });
	await page.waitForFunction(() => !document.getElementById('clear-completed').disabled);
	assert.equal(await editor.inputValue(), 'Draft child');
	assert.deepEqual(await editor.evaluate((input) => [input.selectionStart, input.selectionEnd]), [2, 4]);
	await editor.press('Enter');
	await page.getByText('Draft child', { exact: true }).waitFor();
	assert.equal(await page.getByRole('checkbox', { name: 'Complete Draft child', exact: true }).count(), 1);
	assert.equal(await page.getByRole('button', { name: 'Remove Draft child', exact: true }).count(), 1);
	await page.getByText('Agent update', { exact: true }).waitFor();
	await page.getByText('Group', { exact: true }).dblclick();
	const groupRow = page.locator('.item-row').filter({ has: editor });
	assert.equal(await groupRow.locator('input[type="checkbox"]').count(), 0);
	assert.equal(await groupRow.getByRole('button', { name: /^Remove / }).count(), 0);
	await editor.fill('Renamed group');
	await editor.press('Enter');
	await page.getByText('Renamed group', { exact: true }).waitFor();
	await page.reload();
	await page.getByText('Draft child', { exact: true }).waitFor();
});

test('divider defaults to one-third Notes, resizes and snaps either pane closed, and restores panes', async (t) => {
	const { page } = await openApp(t);
	const divider = page.getByRole('separator', { name: 'Resize Todo and Notes' });
	const todoPane = page.locator('#todo-pane');
	const notesPane = page.locator('#notes-pane');
	const panesBox = await page.locator('#panes').boundingBox();
	const dividerBox = await divider.boundingBox();
	const notesBox = await notesPane.boundingBox();
	const available = panesBox.height - dividerBox.height;
	assert.ok(Math.abs(notesBox.height - available / 3) < 1);
	assert.deepEqual(await divider.getByRole('button').allTextContents(), ['Notes']);
	const toolbar = page.locator('.todo-toolbar');
	assert.equal(await toolbar.getByRole('button', { name: 'Todo', exact: true }).count(), 1);
	assert.equal(await toolbar.getByRole('button', { name: 'Clear completed', exact: true }).count(), 1);
	const toggleBox = await page.getByRole('button', { name: 'Todo', exact: true }).boundingBox();
	const clearBox = await page.getByRole('button', { name: 'Clear completed', exact: true }).boundingBox();
	assert.ok(Math.abs(toggleBox.y - clearBox.y) < 2);

	async function dragDivider(y) {
		const box = await divider.boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width / 2, y, { steps: 10 });
		await page.mouse.up();
	}

	await dragDivider(panesBox.y + panesBox.height / 2);
	assert.ok(Math.abs((await notesPane.boundingBox()).height - available / 2) < 2);
	await dragDivider(panesBox.y + panesBox.height - 30);
	assert.equal(await notesPane.isVisible(), false);
	assert.equal(await todoPane.isVisible(), true);
	assert.ok(Math.abs((await todoPane.boundingBox()).height - available) < 1);
	await page.getByRole('button', { name: 'Notes', exact: true }).click();
	assert.equal(await notesPane.isVisible(), true);
	assert.equal(await todoPane.isVisible(), true);

	await dragDivider(panesBox.y + 30);
	assert.equal(await todoPane.isVisible(), false);
	assert.equal(await notesPane.isVisible(), true);
	assert.ok(Math.abs((await notesPane.boundingBox()).height - available) < 1);
	assert.equal(await page.getByRole('button', { name: 'Todo', exact: true }).getAttribute('aria-expanded'), 'false');
	await page.getByRole('button', { name: 'Todo', exact: true }).click();
	assert.equal(await todoPane.isVisible(), true);
	assert.equal(await notesPane.isVisible(), true);
	await page.getByRole('button', { name: 'Todo', exact: true }).click();
	assert.equal(await todoPane.isVisible(), false);
	await page.getByRole('button', { name: 'Todo', exact: true }).click();
	assert.equal(await todoPane.isVisible(), true);

	await divider.focus();
	await divider.press('End');
	assert.equal(await notesPane.isVisible(), false);
	await divider.press('ArrowUp');
	assert.equal(await notesPane.isVisible(), true);
	await divider.press('Home');
	assert.equal(await todoPane.isVisible(), false);
	await divider.press('ArrowDown');
	assert.equal(await todoPane.isVisible(), true);
	await divider.press('Enter');
	assert.equal(await notesPane.isVisible(), false);
	await divider.press('Enter');
	assert.equal(await notesPane.isVisible(), true);
	await page.setViewportSize({ width: 320, height: 400 });
	assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true);
});

test('completion cascades, clear keeps unfinished items, and composer-style notes save, wrap and scroll', async (t) => {
	const { page, server } = await openApp(t);
	await page.getByRole('checkbox', { name: 'Complete Group', exact: true }).check();
	await page.waitForFunction(() => document.querySelectorAll('input[type="checkbox"]:checked').length === 3);
	await page.getByRole('checkbox', { name: 'Complete Child A', exact: true }).uncheck();
	await page.waitForFunction(() => document.querySelectorAll('input[type="checkbox"]:checked').length === 1);
	await page.getByRole('button', { name: 'Clear completed', exact: true }).click();
	await page.getByText('Child B', { exact: true }).waitFor({ state: 'detached' });
	assert.equal(await page.getByText('Child A', { exact: true }).count(), 1);
	const notes = page.getByRole('textbox', { name: 'Notes', exact: true });
	const value = `  Freeform notes\n\n${'x'.repeat(250)}\n${'Line\n'.repeat(150)}`;
	await notes.fill(value);
	await page.locator('#notes-status').filter({ hasText: 'Notes saved' }).waitFor();
	assert.equal((await (await page.request.get(`${server.url}api/items`)).json()).notes, value);
	const layout = await notes.evaluate((element) => {
		const style = getComputedStyle(element);
		return {
			padding: style.padding,
			borderWidth: style.borderTopWidth,
			borderRadius: style.borderRadius,
			scrolls: element.scrollHeight > element.clientHeight,
			wraps: element.scrollWidth <= element.clientWidth,
		};
	});
	assert.deepEqual(layout, { padding: '8px', borderWidth: '1px', borderRadius: '8px', scrolls: true, wraps: true });
	const focusedBorder = await notes.evaluate((element) => getComputedStyle(element).borderTopColor);
	await page.getByRole('button', { name: 'Todo', exact: true }).focus();
	assert.equal(await notes.evaluate((element) => getComputedStyle(element).borderTopStyle), 'solid');
	assert.notEqual(await notes.evaluate((element) => getComputedStyle(element).borderTopColor), focusedBorder);
	await page.reload();
	await page.getByText('Child A', { exact: true }).waitFor();
	assert.equal(await notes.inputValue(), value);
	await notes.fill('');
	await page.locator('#notes-status').filter({ hasText: 'Notes saved' }).waitFor();
	assert.equal((await (await page.request.get(`${server.url}api/items`)).json()).notes, '');
});
