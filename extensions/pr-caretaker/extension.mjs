import declaration from './extension.json' with { type: 'json' };
import { parsePR } from './github.mjs';
import { startPanel } from './server.mjs';

// Newer hosts inject the SDK under the Microsoft package name.
const sdk = await import('@github/copilot-sdk/extension').catch(error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' && error.code !== 'MODULE_NOT_FOUND') throw error;
    return import('@microsoft/copilot-sdk/extension');
});
const { createCanvas, CanvasError, joinSession } = sdk;
const panels = new Map();
const [meta] = declaration.canvases;

function guarded(fn) {
    return async ctx => {
        try {
            return await fn(ctx);
        } catch (error) {
            if (error instanceof CanvasError) throw error;
            throw new CanvasError('caretaker_error', error.message);
        }
    };
}

const canvas = createCanvas({
    ...meta,
    actions: meta.actions.map(action => ({
        ...action,
        handler: guarded(async ({ instanceId, input }) => {
            const panel = panels.get(instanceId);
            if (!panel) throw new CanvasError('not_open', 'Open PR Caretaker first.');
            if (action.name === 'record_automation') return panel.record(input);
            if (input != null && (typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)) {
                throw new CanvasError('invalid_input', 'This action takes no input.');
            }
            if (action.name === 'refresh') await panel.refresh();
            return panel.summary();
        }),
    })),
    open: guarded(async ({ instanceId, input, session }) => {
        if (!input || Object.keys(input).length !== 1) throw new CanvasError('invalid_input', 'Provide a PR URL.');
        const pr = parsePR(input.url);
        let panel = panels.get(instanceId);
        if (panel && panel.pr.url !== pr.url) {
            throw new CanvasError('different_pr', 'Choose a different instance ID for this PR.');
        }
        if (!panel) {
            panel = await startPanel(pr, message => session.log(message));
            panels.set(instanceId, panel);
        }
        await panel.refresh();
        return { url: panel.url, title: `PR Caretaker · #${pr.number}` };
    }),
    onClose: async ({ instanceId }) => {
        const panel = panels.get(instanceId);
        panels.delete(instanceId);
        await panel?.close();
    },
});

await joinSession({ canvases: { definitions: [canvas] } });
