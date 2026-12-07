import { startTodoServer } from './server.mjs';
import { createTodoStore } from './store.mjs';

const server = await startTodoServer({
	getListKey: () => process.cwd(),
	store: createTodoStore(),
});
console.log(`Todo canvas preview: ${server.url}`);
for (const signal of ['SIGINT', 'SIGTERM']) {
	process.on(signal, async () => {
		await server.close();
		process.exit(0);
	});
}
