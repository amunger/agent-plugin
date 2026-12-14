import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const CANVAS_ID = 'agent-plugin-todo-list';
export const STORAGE_FORMAT = 'agent-plugin-todo-list';
export const STORAGE_VERSION = 1;
const MAX_TEXT_LENGTH = 500;
const MAX_SUBITEMS = 50;

export class StoreError extends Error {
	constructor(code, message) {
		super(message);
		this.name = 'StoreError';
		this.code = code;
	}
}

export function resolveCopilotHome() {
	const envHome = process.env.COPILOT_HOME;
	if (typeof envHome === 'string' && envHome.length > 0) {
		return envHome;
	}
	return path.join(os.homedir(), '.copilot');
}

export function defaultStorageDir() {
	return path.join(resolveCopilotHome(), 'extension-data', CANVAS_ID);
}

export function normalizeListKey(rawKey) {
	if (typeof rawKey !== 'string') {
		return 'default';
	}
	const trimmed = rawKey.trim();
	if (!trimmed) {
		return 'default';
	}
	const looksLikePath = path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed);
	if (looksLikePath) {
		const resolved = path.resolve(trimmed).replace(/[\\/]+$/, '') || path.resolve(trimmed);
		return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
	}
	return trimmed;
}

export function resolveListKey({ input, sessionId }) {
	if (input?.workspace !== undefined) {
		if (typeof input.workspace !== 'string' || !input.workspace.trim()) {
			throw new StoreError('INVALID_INPUT', 'workspace must be a non-empty path or list name.');
		}
		return normalizeListKey(input.workspace);
	}
	if (typeof sessionId !== 'string' || !sessionId.trim()) {
		throw new StoreError('MISSING_SESSION_ID', 'Cannot open session todos without a session ID. Supply workspace to open a shared list.');
	}
	return `session:${sessionId}`;
}

export function storageFilePath(listKey, baseDir = defaultStorageDir()) {
	const normalized = normalizeListKey(listKey);
	const hash = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
	const leaf = path.basename(normalized) || normalized;
	const slug = leaf
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 24) || 'list';
	return path.join(baseDir, `${slug}-${hash}.json`);
}

function makeId() {
	return crypto.randomBytes(6).toString('hex');
}

function validateText(value, fieldName = 'text') {
	if (typeof value !== 'string') {
		throw new StoreError('INVALID_INPUT', `${fieldName} must be a non-empty string.`);
	}
	const trimmed = value.trim();
	if (!trimmed) {
		throw new StoreError('INVALID_INPUT', `${fieldName} must not be empty.`);
	}
	if (trimmed.length > MAX_TEXT_LENGTH) {
		throw new StoreError('INVALID_INPUT', `${fieldName} must be at most ${MAX_TEXT_LENGTH} characters.`);
	}
	return trimmed;
}

function validateLeafItem(item, context) {
	if (!item || typeof item !== 'object' || Array.isArray(item)) {
		throw new StoreError('CORRUPT_DATA', `Invalid ${context} entry in stored todo data.`);
	}
	if (typeof item.id !== 'string' || item.id.trim().length === 0) {
		throw new StoreError('CORRUPT_DATA', `Missing valid id on ${context} entry.`);
	}
	if (typeof item.text !== 'string' || item.text.trim().length === 0) {
		throw new StoreError('CORRUPT_DATA', `Missing valid text on ${context} entry.`);
	}
	if (item.completed !== undefined && typeof item.completed !== 'boolean') {
		throw new StoreError('CORRUPT_DATA', `Invalid completion state on ${context} entry.`);
	}
	return { id: item.id, text: item.text, completed: item.completed ?? false };
}

function validateStoredDocument(raw, expectedKey) {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new StoreError('CORRUPT_DATA', 'Stored todo file is not a JSON object.');
	}
	if (raw.format !== STORAGE_FORMAT) {
		throw new StoreError('CORRUPT_DATA', `Unrecognized todo storage format: ${String(raw.format)}.`);
	}
	if (raw.version !== STORAGE_VERSION) {
		throw new StoreError('CORRUPT_DATA', `Unsupported todo storage version: ${String(raw.version)}.`);
	}
	if (!Array.isArray(raw.items)) {
		throw new StoreError('CORRUPT_DATA', 'Stored todo file is missing an items array.');
	}
	if (raw.notes !== undefined && typeof raw.notes !== 'string') {
		throw new StoreError('CORRUPT_DATA', 'Stored notes must be a string.');
	}

	const items = raw.items.map((entry) => {
		const base = validateLeafItem(entry, 'item');
		if (entry.children === undefined) {
			return base;
		}
		if (!Array.isArray(entry.children)) {
			throw new StoreError('CORRUPT_DATA', `Invalid children field on item "${base.id}".`);
		}
		const children = entry.children.map((child) => validateLeafItem(child, 'subitem'));
		return children.length > 0 ? { ...base, children } : base;
	});

	return {
		format: STORAGE_FORMAT,
		version: STORAGE_VERSION,
		listKey: typeof raw.listKey === 'string' && raw.listKey.length > 0 ? raw.listKey : expectedKey,
		items,
		notes: raw.notes ?? '',
		updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
	};
}

async function atomicWriteJson(filePath, data) {
	const dir = path.dirname(filePath);
	await fs.mkdir(dir, { recursive: true });
	const tmpName = `${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
	const tmpPath = path.join(dir, tmpName);
	const payload = `${JSON.stringify(data, null, 2)}\n`;
	try {
		await fs.writeFile(tmpPath, payload, 'utf8');
		await fs.rename(tmpPath, filePath);
	} catch (error) {
		await fs.rm(tmpPath, { force: true }).catch(() => {});
		throw new StoreError('STORAGE_WRITE_FAILED', `Failed to save todo list: ${error instanceof Error ? error.message : String(error)}`);
	}
}

export function createTodoStore({ baseDir = defaultStorageDir() } = {}) {
	const queues = new Map();

	function enqueue(filePath, fn) {
		const prev = queues.get(filePath) ?? Promise.resolve();
		const next = prev.then(fn, fn);
		const cleanup = next.then(() => {}, () => {}).finally(() => {
			if (queues.get(filePath) === cleanup) {
				queues.delete(filePath);
			}
		});
		queues.set(filePath, cleanup);
		return next;
	}

	async function readDocument(listKey) {
		const normalized = normalizeListKey(listKey);
		const filePath = storageFilePath(normalized, baseDir);
		let rawText;
		try {
			rawText = await fs.readFile(filePath, 'utf8');
		} catch (error) {
			if (error && typeof error === 'object' && error.code === 'ENOENT') {
				return {
					filePath,
					doc: {
						format: STORAGE_FORMAT,
						version: STORAGE_VERSION,
						listKey: normalized,
						items: [],
						notes: '',
						updatedAt: new Date().toISOString(),
					},
				};
			}
			throw new StoreError('STORAGE_READ_FAILED', `Failed to read todo list: ${error instanceof Error ? error.message : String(error)}`);
		}

		let parsed;
		try {
			parsed = JSON.parse(rawText);
		} catch {
			throw new StoreError('CORRUPT_DATA', `Stored todo file is not valid JSON (${path.basename(filePath)}). Refusing to overwrite.`);
		}

		return {
			filePath,
			doc: validateStoredDocument(parsed, normalized),
		};
	}

	function toPublicState(doc) {
		return {
			listKey: doc.listKey,
			items: doc.items,
			notes: doc.notes,
			updatedAt: doc.updatedAt,
		};
	}

	return {
		filePathFor(listKey) {
			return storageFilePath(listKey, baseDir);
		},

		async list(listKey) {
			const { doc } = await readDocument(listKey);
			return toPublicState(doc);
		},

		async addItem(listKey, input) {
			if (!input || typeof input !== 'object' || Array.isArray(input)) {
				throw new StoreError('INVALID_INPUT', 'Input must be an object.');
			}
			const text = validateText(input.text, 'text');
			const parentId = input.parentId === undefined ? undefined : String(input.parentId).trim();
			if (input.parentId !== undefined && (!parentId || parentId.length > 100)) {
				throw new StoreError('INVALID_INPUT', 'parentId must be a non-empty string up to 100 characters.');
			}
			if (parentId && input.subitems !== undefined && input.subitems.length > 0) {
				throw new StoreError('INVALID_INPUT', 'Cannot specify both parentId and subitems (only one level of grouping is supported).');
			}

			let validatedSubitems;
			if (input.subitems !== undefined) {
				if (!Array.isArray(input.subitems)) {
					throw new StoreError('INVALID_INPUT', 'subitems must be an array of strings.');
				}
				if (input.subitems.length > MAX_SUBITEMS) {
					throw new StoreError('INVALID_INPUT', `subitems may contain at most ${MAX_SUBITEMS} entries.`);
				}
				validatedSubitems = input.subitems.map((entry, idx) => validateText(entry, `subitems[${idx}]`));
			}

			const filePath = storageFilePath(listKey, baseDir);
			return enqueue(filePath, async () => {
				const { doc } = await readDocument(listKey);
				let added;

				if (parentId) {
					const parent = doc.items.find((item) => item.id === parentId);
					if (!parent) {
						const isChild = doc.items.some((item) => item.children?.some((c) => c.id === parentId));
						if (isChild) {
							throw new StoreError('INVALID_PARENT', 'Subitems cannot contain nested subitems.');
						}
						throw new StoreError('NOT_FOUND', `Parent item "${parentId}" not found.`);
					}
					added = { id: makeId(), text, completed: false };
					parent.completed = false;
					if (!Array.isArray(parent.children)) {
						parent.children = [];
					}
					parent.children.push(added);
				} else {
					added = { id: makeId(), text, completed: false };
					if (validatedSubitems && validatedSubitems.length > 0) {
						added.children = validatedSubitems.map((subText) => ({ id: makeId(), text: subText, completed: false }));
					}
					doc.items.push(added);
				}

				doc.updatedAt = new Date().toISOString();
				await atomicWriteJson(filePath, doc);
				return { added, state: toPublicState(doc) };
			});
		},

		async removeItem(listKey, id) {
			if (typeof id !== 'string' || id.trim().length === 0 || id.trim().length > 100) {
				throw new StoreError('INVALID_INPUT', 'id must be a non-empty string.');
			}
			const targetId = id.trim();
			const filePath = storageFilePath(listKey, baseDir);

			return enqueue(filePath, async () => {
				const { doc } = await readDocument(listKey);
				let removed = null;

				const topIndex = doc.items.findIndex((item) => item.id === targetId);
				if (topIndex !== -1) {
					[removed] = doc.items.splice(topIndex, 1);
				} else {
					for (const item of doc.items) {
						if (!Array.isArray(item.children)) {
							continue;
						}
						const childIndex = item.children.findIndex((child) => child.id === targetId);
						if (childIndex !== -1) {
							[removed] = item.children.splice(childIndex, 1);
							if (item.children.length === 0) {
								delete item.children;
							}
							break;
						}
					}
				}

				if (!removed) {
					throw new StoreError('NOT_FOUND', `Todo item "${targetId}" not found.`);
				}

				doc.updatedAt = new Date().toISOString();
				await atomicWriteJson(filePath, doc);
				return { removed, state: toPublicState(doc) };
			});
		},

		async updateItem(listKey, id, input) {
			if (typeof id !== 'string' || id.trim().length === 0 || id.trim().length > 100) {
				throw new StoreError('INVALID_INPUT', 'id must be a non-empty string.');
			}
			if (!input || typeof input !== 'object' || Array.isArray(input)) {
				throw new StoreError('INVALID_INPUT', 'Input must be an object.');
			}
			const targetId = id.trim();
			if (input.text === undefined && input.completed === undefined) {
				throw new StoreError('INVALID_INPUT', 'Specify text or completed.');
			}
			const text = input.text === undefined ? undefined : validateText(input.text, 'text');
			if (input.completed !== undefined && typeof input.completed !== 'boolean') {
				throw new StoreError('INVALID_INPUT', 'completed must be a boolean.');
			}
			const filePath = storageFilePath(listKey, baseDir);

			return enqueue(filePath, async () => {
				const { doc } = await readDocument(listKey);
				let updated = null;

				for (const item of doc.items) {
					if (item.id === targetId) {
						if (text !== undefined) item.text = text;
						if (input.completed !== undefined) {
							item.completed = input.completed;
							for (const child of item.children ?? []) child.completed = input.completed;
						}
						updated = item;
						break;
					}
					if (Array.isArray(item.children)) {
						const child = item.children.find((c) => c.id === targetId);
						if (child) {
							if (text !== undefined) child.text = text;
							if (input.completed !== undefined) {
								child.completed = input.completed;
								if (!input.completed) item.completed = false;
							}
							updated = child;
							break;
						}
					}
				}

				if (!updated) {
					throw new StoreError('NOT_FOUND', `Todo item "${targetId}" not found.`);
				}

				doc.updatedAt = new Date().toISOString();
				await atomicWriteJson(filePath, doc);
				return { updated, state: toPublicState(doc) };
			});
		},

		async moveItem(listKey, id, input) {
			if (typeof id !== 'string' || id.trim().length === 0 || id.trim().length > 100) {
				throw new StoreError('INVALID_INPUT', 'id must be a non-empty string.');
			}
			if (!input || typeof input !== 'object' || Array.isArray(input) || !('parentId' in input)) {
				throw new StoreError('INVALID_INPUT', 'parentId must be a string or null.');
			}
			const targetId = id.trim();
			let targetParentId = null;
			if (input.parentId !== null) {
				if (typeof input.parentId !== 'string' || input.parentId.trim().length === 0 || input.parentId.trim().length > 100) {
					throw new StoreError('INVALID_INPUT', 'parentId must be a non-empty string or null.');
				}
				targetParentId = input.parentId.trim();
			}
			if (targetParentId === targetId) {
				throw new StoreError('INVALID_MOVE', 'Cannot move an item into itself.');
			}

			const filePath = storageFilePath(listKey, baseDir);

			return enqueue(filePath, async () => {
				const { doc } = await readDocument(listKey);

				let sourceTopIndex = doc.items.findIndex((item) => item.id === targetId);
				let sourceParent = null;
				let sourceChildIndex = -1;
				let movingItem = null;

				if (sourceTopIndex !== -1) {
					movingItem = doc.items[sourceTopIndex];
				} else {
					for (const item of doc.items) {
						if (!Array.isArray(item.children)) {
							continue;
						}
						const idx = item.children.findIndex((c) => c.id === targetId);
						if (idx !== -1) {
							sourceParent = item;
							sourceChildIndex = idx;
							movingItem = item.children[idx];
							break;
						}
					}
				}

				if (!movingItem) {
					throw new StoreError('NOT_FOUND', `Todo item "${targetId}" not found.`);
				}

				if (targetParentId === null) {
					if (sourceParent === null) {
						return { moved: movingItem, state: toPublicState(doc) };
					}
					sourceParent.children.splice(sourceChildIndex, 1);
					if (sourceParent.children.length === 0) {
						delete sourceParent.children;
					}
					doc.items.push(movingItem);
				} else {
					if (Array.isArray(movingItem.children) && movingItem.children.length > 0) {
						throw new StoreError('INVALID_MOVE', 'Cannot nest a group with subitems inside another item.');
					}
					const targetParent = doc.items.find((item) => item.id === targetParentId);
					if (!targetParent) {
						const isChild = doc.items.some((item) => item.children?.some((c) => c.id === targetParentId));
						if (isChild) {
							throw new StoreError('INVALID_PARENT', 'Subitems cannot contain nested subitems.');
						}
						throw new StoreError('NOT_FOUND', `Parent item "${targetParentId}" not found.`);
					}
					if (sourceParent && sourceParent.id === targetParent.id) {
						return { moved: movingItem, state: toPublicState(doc) };
					}

					if (sourceTopIndex !== -1) {
						doc.items.splice(sourceTopIndex, 1);
					} else if (sourceParent) {
						sourceParent.children.splice(sourceChildIndex, 1);
						if (sourceParent.children.length === 0) {
							delete sourceParent.children;
						}
					}

					if (!Array.isArray(targetParent.children)) {
						targetParent.children = [];
					}
					targetParent.children.push(movingItem);
					if (!movingItem.completed) targetParent.completed = false;
				}

				doc.updatedAt = new Date().toISOString();
				await atomicWriteJson(filePath, doc);
				return { moved: movingItem, state: toPublicState(doc) };
			});
		},

		async clearCompleted(listKey) {
			const filePath = storageFilePath(listKey, baseDir);
			return enqueue(filePath, async () => {
				const { doc } = await readDocument(listKey);
				doc.items = doc.items.filter((item) => !item.completed);
				for (const item of doc.items) {
					if (item.children) {
						item.children = item.children.filter((child) => !child.completed);
						if (item.children.length === 0) delete item.children;
					}
				}
				doc.updatedAt = new Date().toISOString();
				await atomicWriteJson(filePath, doc);
				return { state: toPublicState(doc) };
			});
		},

		async updateNotes(listKey, input) {
			if (!input || typeof input.notes !== 'string') {
				throw new StoreError('INVALID_INPUT', 'notes must be a string.');
			}
			const filePath = storageFilePath(listKey, baseDir);
			return enqueue(filePath, async () => {
				const { doc } = await readDocument(listKey);
				doc.notes = input.notes;
				doc.updatedAt = new Date().toISOString();
				await atomicWriteJson(filePath, doc);
				return { state: toPublicState(doc) };
			});
		},
	};
}
