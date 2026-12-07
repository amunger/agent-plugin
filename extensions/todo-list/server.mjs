import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StoreError } from './store.mjs';

const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui');
const MAX_BODY_BYTES = 64 * 1024;
const HEARTBEAT_MS = 25_000;

function sendJson(res, statusCode, body) {
	const payload = JSON.stringify(body);
	res.writeHead(statusCode, {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
	});
	res.end(payload);
}

function sendAsset(res, contentType, content) {
	res.writeHead(200, {
		'Content-Type': contentType,
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
	});
	res.end(content);
}

async function readJsonBody(req) {
	let total = 0;
	const chunks = [];
	for await (const chunk of req) {
		total += chunk.length;
		if (total > MAX_BODY_BYTES) {
			throw new StoreError('PAYLOAD_TOO_LARGE', 'Request body exceeds 64 KiB limit.');
		}
		chunks.push(chunk);
	}
	const raw = Buffer.concat(chunks).toString('utf8');
	try {
		return JSON.parse(raw);
	} catch {
		throw new StoreError('INVALID_INPUT', 'Request body must be valid JSON.');
	}
}

function statusForStoreError(error) {
	switch (error.code) {
		case 'INVALID_INPUT':
		case 'INVALID_PARENT':
		case 'INVALID_MOVE':
			return 400;
		case 'NOT_FOUND':
			return 404;
		case 'PAYLOAD_TOO_LARGE':
			return 413;
		case 'CORRUPT_DATA':
			return 409;
		default:
			return 500;
	}
}

export async function startTodoServer({ getListKey, store }) {
	const [indexHtml, appCss, appJs] = await Promise.all([
		fs.readFile(path.join(UI_DIR, 'index.html'), 'utf8'),
		fs.readFile(path.join(UI_DIR, 'app.css'), 'utf8'),
		fs.readFile(path.join(UI_DIR, 'app.js'), 'utf8'),
	]);

	const sseClients = new Set();

	function notifyChange(state) {
		const data = `event: state\ndata: ${JSON.stringify(state)}\n\n`;
		for (const client of sseClients) {
			try {
				client.write(data);
			} catch {
				sseClients.delete(client);
			}
		}
	}

	const heartbeat = setInterval(() => {
		for (const client of sseClients) {
			try {
				client.write(': keepalive\n\n');
			} catch {
				sseClients.delete(client);
			}
		}
	}, HEARTBEAT_MS);
	heartbeat.unref?.();

	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');
		const method = req.method ?? 'GET';

		try {
			if (method === 'GET' && url.pathname === '/') {
				sendAsset(res, 'text/html; charset=utf-8', indexHtml);
				return;
			}
			if (method === 'GET' && url.pathname === '/app.css') {
				sendAsset(res, 'text/css; charset=utf-8', appCss);
				return;
			}
			if (method === 'GET' && url.pathname === '/app.js') {
				sendAsset(res, 'application/javascript; charset=utf-8', appJs);
				return;
			}

			if (method === 'GET' && url.pathname === '/events') {
				res.writeHead(200, {
					'Content-Type': 'text/event-stream; charset=utf-8',
					'Cache-Control': 'no-cache, no-transform',
					'Connection': 'keep-alive',
					'X-Content-Type-Options': 'nosniff',
				});
				res.write(': connected\n\n');
				sseClients.add(res);
				req.on('close', () => {
					sseClients.delete(res);
				});
				return;
			}

			if (method === 'GET' && url.pathname === '/api/items') {
				const state = await store.list(getListKey());
				sendJson(res, 200, state);
				return;
			}

			if (method === 'POST' && url.pathname === '/api/items') {
				const body = await readJsonBody(req);
				const result = await store.addItem(getListKey(), body);
				notifyChange(result.state);
				sendJson(res, 201, result);
				return;
			}

			if (method === 'POST' && url.pathname === '/api/clear-completed') {
				const result = await store.clearCompleted(getListKey());
				notifyChange(result.state);
				sendJson(res, 200, result);
				return;
			}

			if (method === 'PUT' && url.pathname === '/api/notes') {
				const result = await store.updateNotes(getListKey(), await readJsonBody(req));
				notifyChange(result.state);
				sendJson(res, 200, result);
				return;
			}

			if (method === 'PATCH' && url.pathname.startsWith('/api/items/')) {
				const id = decodeURIComponent(url.pathname.slice('/api/items/'.length));
				const body = await readJsonBody(req);
				const result = await store.updateItem(getListKey(), id, body);
				notifyChange(result.state);
				sendJson(res, 200, result);
				return;
			}

			if (method === 'POST' && url.pathname.startsWith('/api/items/') && url.pathname.endsWith('/move')) {
				const rawId = url.pathname.slice('/api/items/'.length, -'/move'.length);
				const id = decodeURIComponent(rawId);
				const body = await readJsonBody(req);
				const result = await store.moveItem(getListKey(), id, body);
				notifyChange(result.state);
				sendJson(res, 200, result);
				return;
			}

			if (method === 'DELETE' && url.pathname.startsWith('/api/items/')) {
				const id = decodeURIComponent(url.pathname.slice('/api/items/'.length));
				const result = await store.removeItem(getListKey(), id);
				notifyChange(result.state);
				sendJson(res, 200, result);
				return;
			}

			sendJson(res, 404, { error: 'NOT_FOUND', message: 'Route not found.' });
		} catch (error) {
			if (error instanceof StoreError) {
				sendJson(res, statusForStoreError(error), { error: error.code, message: error.message });
				return;
			}
			sendJson(res, 500, {
				error: 'INTERNAL_ERROR',
				message: error instanceof Error ? error.message : String(error),
			});
		}
	});

	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			server.off('error', reject);
			resolve();
		});
	});

	const address = server.address();
	const port = typeof address === 'object' && address ? address.port : 0;

	return {
		port,
		url: `http://127.0.0.1:${port}/`,
		notifyChange,
		async close() {
			clearInterval(heartbeat);
			for (const client of sseClients) {
				try {
					client.end();
				} catch {
					// Ignore already-closed SSE responses.
				}
			}
			sseClients.clear();
			await new Promise((resolve) => server.close(() => resolve()));
		},
	};
}
