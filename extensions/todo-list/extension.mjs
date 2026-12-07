import { CanvasError, createCanvas, joinSession } from '@github/copilot-sdk/extension';
import declaration from './extension.json' with { type: 'json' };
import { startTodoServer } from './server.mjs';
import { createTodoStore, normalizeListKey, StoreError } from './store.mjs';

const store = createTodoStore();
const instances = new Map();

function resolveListKey(input, workingDirectory) {
	if (input && typeof input.workspace === 'string' && input.workspace.trim().length > 0) {
		return normalizeListKey(input.workspace);
	}
	if (typeof workingDirectory === 'string' && workingDirectory.trim().length > 0) {
		return normalizeListKey(workingDirectory);
	}
	return 'default';
}

function toCanvasError(error, fallbackCode) {
	if (error instanceof CanvasError) {
		return error;
	}
	if (error instanceof StoreError) {
		return new CanvasError(error.code, error.message);
	}
	return new CanvasError(fallbackCode, error instanceof Error ? error.message : String(error));
}

function getInstanceOrThrow(instanceId) {
	const entry = instances.get(instanceId);
	if (!entry) {
		throw new CanvasError('INSTANCE_NOT_FOUND', `Canvas instance "${instanceId}" is not open.`);
	}
	return entry;
}

const actionHandlers = {
	async list_items({ instanceId }) {
		try {
			const entry = await getInstanceOrThrow(instanceId);
			return await store.list(entry.listKey);
		} catch (error) {
			throw toCanvasError(error, 'LIST_FAILED');
		}
	},

	async add_item({ instanceId, input }) {
		try {
			const entry = await getInstanceOrThrow(instanceId);
			const result = await store.addItem(entry.listKey, input);
			entry.server.notifyChange(result.state);
			return result;
		} catch (error) {
			throw toCanvasError(error, 'ADD_FAILED');
		}
	},

	async remove_item({ instanceId, input }) {
		try {
			const entry = await getInstanceOrThrow(instanceId);
			const result = await store.removeItem(entry.listKey, input?.id);
			entry.server.notifyChange(result.state);
			return result;
		} catch (error) {
			throw toCanvasError(error, 'REMOVE_FAILED');
		}
	},

	async update_item({ instanceId, input }) {
		try {
			const entry = await getInstanceOrThrow(instanceId);
			const result = await store.updateItem(entry.listKey, input?.id, input);
			entry.server.notifyChange(result.state);
			return result;
		} catch (error) {
			throw toCanvasError(error, 'UPDATE_FAILED');
		}
	},

	async move_item({ instanceId, input }) {
		try {
			const entry = await getInstanceOrThrow(instanceId);
			const result = await store.moveItem(entry.listKey, input?.id, input);
			entry.server.notifyChange(result.state);
			return result;
		} catch (error) {
			throw toCanvasError(error, 'MOVE_FAILED');
		}
	},
};

await joinSession({
	canvases: {
		definitions: declaration.canvases.map((canvas) =>
			createCanvas({
				...canvas,
				...(canvas.actions
					? {
						actions: canvas.actions.map((action) => ({
							...action,
							handler: actionHandlers[action.name],
						})),
					}
					: {}),
				async open({ instanceId, input, workingDirectory, session }) {
					const requestedKey = resolveListKey(input, workingDirectory);
					const title = typeof input?.title === 'string' && input.title.trim().length > 0
						? input.title.trim()
						: canvas.displayName;

					try {
						// Validate storage readability up front so corrupt data is surfaced clearly.
						const state = await store.list(requestedKey);
						const existing = instances.get(instanceId);
						if (existing) {
							const entry = await existing;
							const changed = entry.listKey !== requestedKey;
							entry.listKey = requestedKey;
							if (changed) {
								entry.server.notifyChange(state);
							}
							return { url: entry.server.url, title };
						}

						const pending = (async () => {
							const entry = { listKey: requestedKey, server: null };
							entry.server = await startTodoServer({
								getListKey: () => entry.listKey,
								store,
							});
							return entry;
						})().catch((error) => {
							instances.delete(instanceId);
							throw error;
						});

						instances.set(instanceId, pending);
						const entry = await pending;
						await session?.log?.(`Todo canvas opened (${instanceId})`, { level: 'info' });
						return { url: entry.server.url, title };
					} catch (error) {
						throw toCanvasError(error, 'OPEN_FAILED');
					}
				},
				async onClose({ instanceId }) {
					const pending = instances.get(instanceId);
					if (!pending) {
						return;
					}
					instances.delete(instanceId);
					try {
						const entry = await pending;
						await entry.server.close();
					} catch {
						// Ignore cleanup errors on close.
					}
				},
			}),
		),
	},
});
