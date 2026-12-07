const addForm = document.getElementById('add-form');
const addInput = document.getElementById('add-input');
const todoList = document.getElementById('todo-list');
const emptyState = document.getElementById('empty-state');
const errorBanner = document.getElementById('error-banner');
const liveStatus = document.getElementById('live-status');
const clearCompletedButton = document.getElementById('clear-completed');
const notes = document.getElementById('notes');
const notesStatus = document.getElementById('notes-status');
let notesDirty = false;
let notesSaveTimer;
let savingNotes = false;

let currentItems = [];
const collapsedGroups = new Set();
let activeSubitemParentId = null;
let editingItemId = null;
let dragState = null; // { id, parentId }

function announce(message) {
	liveStatus.textContent = '';
	requestAnimationFrame(() => {
		liveStatus.textContent = message;
	});
}

function showError(message) {
	if (!message) {
		errorBanner.hidden = true;
		errorBanner.textContent = '';
		return;
	}
	errorBanner.textContent = message;
	errorBanner.hidden = false;
}

async function apiRequest(url, options) {
	const response = await fetch(url, {
		...options,
		headers: {
			'Content-Type': 'application/json',
			...(options?.headers ?? {}),
		},
	});
	const data = await response.json().catch(() => ({}));
	if (!response.ok) {
		throw new Error(data.message || `Request failed (${response.status})`);
	}
	return data;
}

async function addItem(text, parentId) {
	const trimmed = text.trim();
	if (!trimmed) {
		return;
	}
	showError('');
	const payload = parentId ? { text: trimmed, parentId } : { text: trimmed };
	const result = await apiRequest('/api/items', {
		method: 'POST',
		body: JSON.stringify(payload),
	});
	if (parentId) {
		collapsedGroups.delete(parentId);
	}
	applyState(result.state);
	announce(`Added ${trimmed}`);
}

async function updateItem(id, text) {
	const trimmed = text.trim();
	if (!trimmed) {
		return;
	}
	showError('');
	const result = await apiRequest(`/api/items/${encodeURIComponent(id)}`, {
		method: 'PATCH',
		body: JSON.stringify({ text: trimmed }),
	});
	applyState(result.state);
	announce(`Updated ${trimmed}`);
}

async function moveItem(id, parentId) {
	showError('');
	const result = await apiRequest(`/api/items/${encodeURIComponent(id)}/move`, {
		method: 'POST',
		body: JSON.stringify({ parentId }),
	});
	if (parentId) {
		collapsedGroups.delete(parentId);
	}
	applyState(result.state);
	announce(parentId ? 'Moved item into group' : 'Moved item to top level');
}

async function removeItem(id, label) {
	showError('');
	const result = await apiRequest(`/api/items/${encodeURIComponent(id)}`, {
		method: 'DELETE',
	});
	if (activeSubitemParentId === id) {
		activeSubitemParentId = null;
	}
	if (editingItemId === id) {
		editingItemId = null;
	}
	collapsedGroups.delete(id);
	applyState(result.state);
	announce(`Removed ${label}`);
}

function createEditInput(item) {
	const input = document.createElement('input');
	input.type = 'text';
	input.className = 'text-input edit-input';
	input.maxLength = 500;
	input.value = item.text;
	input.setAttribute('aria-label', `Edit ${item.text}`);

	let finished = false;
	async function commit() {
		if (finished) {
			return;
		}
		finished = true;
		const nextText = input.value.trim();
		if (!nextText || nextText === item.text) {
			editingItemId = null;
			render();
			return;
		}
		input.disabled = true;
		try {
			editingItemId = null;
			await updateItem(item.id, nextText);
		} catch (error) {
			editingItemId = item.id;
			showError(error instanceof Error ? error.message : String(error));
			render();
		}
	}

	input.addEventListener('keydown', (event) => {
		if (event.key === 'Enter') {
			event.preventDefault();
			void commit();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			finished = true;
			editingItemId = null;
			render();
		}
	});

	input.addEventListener('blur', () => {
		void commit();
	});

	return input;
}

function createCompletionCheckbox(item) {
	const checkbox = document.createElement('input');
	checkbox.type = 'checkbox';
	checkbox.className = 'completion-checkbox';
	checkbox.checked = item.completed;
	checkbox.setAttribute('aria-label', `Complete ${item.text}`);
	checkbox.addEventListener('change', async () => {
		checkbox.disabled = true;
		try {
			const result = await apiRequest(`/api/items/${encodeURIComponent(item.id)}`, {
				method: 'PATCH',
				body: JSON.stringify({ completed: checkbox.checked }),
			});
			applyState(result.state);
		} catch (error) {
			checkbox.checked = item.completed;
			checkbox.disabled = false;
			showError(error instanceof Error ? error.message : String(error));
		}
	});
	return checkbox;
}

function attachDragSource(row, itemId, parentId) {
	const handle = document.createElement('span');
	handle.className = 'item-bullet item-row--draggable';
	handle.textContent = ':';
	handle.title = 'Drag to move';
	handle.setAttribute('aria-hidden', 'true');
	handle.draggable = true;
	row.appendChild(handle);
	handle.addEventListener('dragstart', (event) => {
		if (editingItemId) {
			event.preventDefault();
			return;
		}
		dragState = { id: itemId, parentId };
		row.classList.add('item-row--dragging');
		if (event.dataTransfer) {
			event.dataTransfer.effectAllowed = 'move';
			event.dataTransfer.setData('text/plain', itemId);
		}
		updateRootDropZoneVisibility();
	});
	handle.addEventListener('dragend', () => {
		dragState = null;
		row.classList.remove('item-row--dragging');
		clearDropHighlights();
		updateRootDropZoneVisibility();
	});
}

function canDropOntoGroup(targetGroupId) {
	if (!dragState) {
		return false;
	}
	if (dragState.id === targetGroupId) {
		return false;
	}
	if (dragState.parentId === targetGroupId) {
		return false;
	}
	return true;
}

function clearDropHighlights() {
	for (const el of todoList.querySelectorAll('.item-row--drop-target')) {
		el.classList.remove('item-row--drop-target');
	}
	for (const element of document.querySelectorAll('.root-drop-target--active')) {
		element.classList.remove('root-drop-target--active');
	}
}

function attachGroupDropTarget(element, targetGroupId, highlightRow) {
	element.addEventListener('dragover', (event) => {
		if (!canDropOntoGroup(targetGroupId)) {
			return;
		}
		event.preventDefault();
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect = 'move';
		}
		highlightRow.classList.add('item-row--drop-target');
	});
	element.addEventListener('dragleave', (event) => {
		if (!element.contains(event.relatedTarget)) {
			highlightRow.classList.remove('item-row--drop-target');
		}
	});
	element.addEventListener('drop', (event) => {
		if (!canDropOntoGroup(targetGroupId)) {
			return;
		}
		event.preventDefault();
		const movingId = dragState.id;
		dragState = null;
		clearDropHighlights();
		updateRootDropZoneVisibility();
		moveItem(movingId, targetGroupId).catch((error) => {
			showError(error instanceof Error ? error.message : String(error));
		});
	});
}

function attachRootDropTarget(element, acceptsEvent = () => true) {
	function canDrop(event) {
		return dragState?.parentId && acceptsEvent(event);
	}
	element.addEventListener('dragover', (event) => {
		if (!canDrop(event)) {
			element.classList.remove('root-drop-target--active');
			return;
		}
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
		element.classList.add('root-drop-target--active');
	});
	element.addEventListener('dragleave', (event) => {
		if (!element.contains(event.relatedTarget)) {
			element.classList.remove('root-drop-target--active');
		}
	});
	element.addEventListener('drop', (event) => {
		if (!canDrop(event)) return;
		event.preventDefault();
		event.stopPropagation();
		const movingId = dragState.id;
		dragState = null;
		clearDropHighlights();
		updateRootDropZoneVisibility();
		moveItem(movingId, null).catch((error) => {
			showError(error instanceof Error ? error.message : String(error));
		});
	});
}

attachRootDropTarget(addForm);
attachRootDropTarget(todoList, (event) => !event.target.closest('.todo-item'));

function ensureRootDropZone() {
	let zone = document.getElementById('root-drop-zone');
	if (!zone) {
		zone = document.createElement('div');
		zone.id = 'root-drop-zone';
		zone.className = 'root-drop-zone';
		zone.textContent = 'Drop here to move to top level';
		zone.hidden = true;
		attachRootDropTarget(zone);
		todoList.insertAdjacentElement('afterend', zone);
	}
	return zone;
}

function updateRootDropZoneVisibility() {
	const zone = ensureRootDropZone();
	zone.hidden = !(dragState && dragState.parentId);
}

function createTextElement(item, isGroup) {
	const textEl = document.createElement('span');
	textEl.className = isGroup ? 'item-text item-text--group' : 'item-text';
	textEl.textContent = item.text;
	textEl.tabIndex = 0;
	textEl.title = 'Double-click or press Enter to edit';
	textEl.addEventListener('dblclick', () => {
		editingItemId = item.id;
		render();
	});
	textEl.addEventListener('keydown', (event) => {
		if (event.key === 'Enter' || event.key === 'F2') {
			event.preventDefault();
			editingItemId = item.id;
			render();
		}
	});
	return textEl;
}

function createSubitemForm(parentId, parentText) {
	const form = document.createElement('form');
	form.className = 'subitem-form';
	form.autocomplete = 'off';

	const input = document.createElement('input');
	input.type = 'text';
	input.className = 'text-input subitem-input';
	input.maxLength = 500;
	input.placeholder = 'Add subitem…';
	input.setAttribute('aria-label', `Add subitem to ${parentText}`);

	input.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') {
			event.preventDefault();
			activeSubitemParentId = null;
			render();
		}
	});

	input.addEventListener('blur', () => {
		if (!input.value.trim() && activeSubitemParentId === parentId) {
			activeSubitemParentId = null;
			render();
		}
	});

	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		const value = input.value.trim();
		if (!value) {
			activeSubitemParentId = null;
			render();
			return;
		}
		input.disabled = true;
		try {
			await addItem(value, parentId);
			activeSubitemParentId = null;
			render();
		} catch (error) {
			input.disabled = false;
			input.focus();
			showError(error instanceof Error ? error.message : String(error));
		}
	});

	form.appendChild(input);
	return { form, input };
}

function render() {
	const hadActiveInput = document.activeElement?.classList?.contains('subitem-input');
	const draftSubitem = hadActiveInput ? document.activeElement.value : '';

	todoList.replaceChildren();
	emptyState.hidden = currentItems.length > 0;

	let inputToFocus = null;
	let editInputToFocus = null;

	for (const item of currentItems) {
		const hasChildren = Array.isArray(item.children) && item.children.length > 0;
		const isCollapsed = hasChildren && collapsedGroups.has(item.id);
		const isEditing = editingItemId === item.id;

		const li = document.createElement('li');
		li.className = 'todo-item';

		const row = document.createElement('div');
		row.className = 'item-row';
		row.classList.toggle('item-row--completed', item.completed);

		if (!hasChildren && !isEditing) {
			attachDragSource(row, item.id, null);
		}
		attachGroupDropTarget(li, item.id, row);

		if (hasChildren) {
			const toggle = document.createElement('button');
			toggle.type = 'button';
			toggle.className = 'toggle-btn';
			toggle.textContent = isCollapsed ? '▸' : '▾';
			toggle.setAttribute('aria-expanded', String(!isCollapsed));
			toggle.setAttribute('aria-label', `${isCollapsed ? 'Expand' : 'Collapse'} ${item.text}`);
			toggle.addEventListener('click', () => {
				if (collapsedGroups.has(item.id)) {
					collapsedGroups.delete(item.id);
				} else {
					collapsedGroups.add(item.id);
				}
				render();
			});
			row.appendChild(toggle);
		}
		if (!isEditing) row.appendChild(createCompletionCheckbox(item));

		if (isEditing) {
			const editInput = createEditInput(item);
			row.appendChild(editInput);
			editInputToFocus = editInput;
		} else {
			row.appendChild(createTextElement(item, hasChildren));
		}

		const actions = document.createElement('span');
		actions.className = 'row-actions';

		const addSubBtn = document.createElement('button');
		addSubBtn.type = 'button';
		addSubBtn.className = 'icon-btn';
		addSubBtn.textContent = '+';
		addSubBtn.title = 'Add subitem';
		addSubBtn.setAttribute('aria-label', `Add subitem to ${item.text}`);
		addSubBtn.addEventListener('click', () => {
			collapsedGroups.delete(item.id);
			activeSubitemParentId = activeSubitemParentId === item.id ? null : item.id;
			render();
		});
		actions.appendChild(addSubBtn);

		const removeBtn = document.createElement('button');
		removeBtn.type = 'button';
		removeBtn.className = 'icon-btn icon-btn--remove';
		removeBtn.textContent = '×';
		removeBtn.title = 'Remove';
		removeBtn.setAttribute('aria-label', `Remove ${item.text}`);
		removeBtn.addEventListener('click', () => {
			removeItem(item.id, item.text).catch((error) => {
				showError(error instanceof Error ? error.message : String(error));
			});
		});
		if (!isEditing) actions.appendChild(removeBtn);

		row.appendChild(actions);
		li.appendChild(row);

		if (hasChildren && !isCollapsed) {
			const subList = document.createElement('ul');
			subList.className = 'subitem-list';
			subList.setAttribute('aria-label', `Subitems of ${item.text}`);

			for (const child of item.children) {
				const isEditingChild = editingItemId === child.id;
				const subLi = document.createElement('li');
				subLi.className = 'todo-item';

				const subRow = document.createElement('div');
				subRow.className = 'item-row';
				subRow.classList.toggle('item-row--completed', child.completed);

				if (!isEditingChild) {
					attachDragSource(subRow, child.id, item.id);
				}
				if (!isEditingChild) subRow.appendChild(createCompletionCheckbox(child));

				if (isEditingChild) {
					const editInput = createEditInput(child);
					subRow.appendChild(editInput);
					editInputToFocus = editInput;
				} else {
					subRow.appendChild(createTextElement(child, false));
				}

				const subActions = document.createElement('span');
				subActions.className = 'row-actions';

				const subRemoveBtn = document.createElement('button');
				subRemoveBtn.type = 'button';
				subRemoveBtn.className = 'icon-btn icon-btn--remove';
				subRemoveBtn.textContent = '×';
				subRemoveBtn.title = 'Remove';
				subRemoveBtn.setAttribute('aria-label', `Remove ${child.text}`);
				subRemoveBtn.addEventListener('click', () => {
					removeItem(child.id, child.text).catch((error) => {
						showError(error instanceof Error ? error.message : String(error));
					});
				});
				if (!isEditingChild) subActions.appendChild(subRemoveBtn);
				subRow.appendChild(subActions);

				subLi.appendChild(subRow);
				subList.appendChild(subLi);
			}

			li.appendChild(subList);
		}

		if (activeSubitemParentId === item.id) {
			const { form, input } = createSubitemForm(item.id, item.text);
			if (draftSubitem) {
				input.value = draftSubitem;
			}
			li.appendChild(form);
			inputToFocus = input;
		}

		todoList.appendChild(li);
	}

	updateRootDropZoneVisibility();

	if (editInputToFocus) {
		editInputToFocus.focus();
		editInputToFocus.select();
	} else if (inputToFocus) {
		inputToFocus.focus();
	}
}

function applyState(state) {
	if (!state || !Array.isArray(state.items)) {
		return;
	}
	currentItems = state.items;
	clearCompletedButton.disabled = !currentItems.some((item) =>
		item.completed || item.children?.some((child) => child.completed));
	if (!notesDirty) notes.value = state.notes ?? '';
	if (editingItemId && todoList.querySelector('.edit-input') && currentItems.some((item) =>
		item.id === editingItemId || item.children?.some((child) => child.id === editingItemId))) {
		return;
	}
	render();
}

clearCompletedButton.addEventListener('click', async () => {
	clearCompletedButton.disabled = true;
	try {
		const result = await apiRequest('/api/clear-completed', { method: 'POST' });
		applyState(result.state);
		announce('Cleared completed items');
	} catch (error) {
		clearCompletedButton.disabled = false;
		showError(error instanceof Error ? error.message : String(error));
	}
});

async function saveNotes() {
	if (savingNotes || !notesDirty) return;
	savingNotes = true;
	const value = notes.value;
	try {
		const result = await apiRequest('/api/notes', {
			method: 'PUT',
			body: JSON.stringify({ notes: value }),
		});
		notesDirty = notes.value !== value;
		notesStatus.textContent = notesDirty ? 'Notes unsaved' : 'Notes saved';
		applyState(result.state);
	} catch (error) {
		notesStatus.textContent = 'Notes not saved';
		showError(error instanceof Error ? error.message : String(error));
	} finally {
		savingNotes = false;
		if (notesDirty && notes.value !== value) {
			clearTimeout(notesSaveTimer);
			notesSaveTimer = setTimeout(() => { void saveNotes(); }, 400);
		}
	}
}

notes.addEventListener('input', () => {
	notesDirty = true;
	notesStatus.textContent = 'Notes unsaved';
	clearTimeout(notesSaveTimer);
	notesSaveTimer = setTimeout(() => { void saveNotes(); }, 400);
});
notes.addEventListener('blur', () => {
	clearTimeout(notesSaveTimer);
	void saveNotes();
});
window.addEventListener('beforeunload', (event) => {
	if (notesDirty) event.preventDefault();
});

addForm.addEventListener('submit', async (event) => {
	event.preventDefault();
	const value = addInput.value.trim();
	if (!value) {
		return;
	}
	addInput.disabled = true;
	try {
		await addItem(value);
		addInput.value = '';
	} catch (error) {
		showError(error instanceof Error ? error.message : String(error));
	} finally {
		addInput.disabled = false;
		addInput.focus();
	}
});

async function loadInitial() {
	try {
		const state = await apiRequest('/api/items', { method: 'GET' });
		showError('');
		applyState(state);
	} catch (error) {
		showError(error instanceof Error ? error.message : String(error));
	}
}

function connectEvents() {
	const events = new EventSource('/events');
	events.addEventListener('state', (event) => {
		try {
			const state = JSON.parse(event.data);
			showError('');
			applyState(state);
		} catch {
			// Ignore malformed events.
		}
	});
}

const panes = document.getElementById('panes');
const todoPane = document.getElementById('todo-pane');
const notesPane = document.getElementById('notes-pane');
const divider = document.getElementById('pane-divider');
const toggleTodo = document.getElementById('toggle-todo');
const toggleNotes = document.getElementById('notes-title');
const minimumPaneHeight = 64;
let notesShare = 1 / 3;
let expandedNotesShare = notesShare;
let resizePointerId = null;

function setNotesShare(share) {
	notesShare = Math.max(0, Math.min(1, share));
	if (notesShare > 0 && notesShare < 1) expandedNotesShare = notesShare;
	todoPane.hidden = notesShare === 1;
	notesPane.hidden = notesShare === 0;
	panes.style.gridTemplateRows = `minmax(0, ${1 - notesShare}fr) 20px minmax(0, ${notesShare}fr)`;
	divider.setAttribute('aria-valuenow', String(Math.round(notesShare * 100)));
	divider.setAttribute('aria-valuetext', notesShare === 0 ? 'Todo only'
		: notesShare === 1 ? 'Notes only' : `Notes ${Math.round(notesShare * 100)} percent`);
	toggleTodo.setAttribute('aria-expanded', String(!todoPane.hidden));
	document.getElementById('todo-twistie').textContent = todoPane.hidden ? '▸' : '▾';
	toggleNotes.setAttribute('aria-expanded', String(!notesPane.hidden));
}

function resizeNotes(height) {
	const available = panes.clientHeight - divider.offsetHeight;
	if (available <= 0) return;
	setNotesShare(height < minimumPaneHeight ? 0
		: available - height < minimumPaneHeight ? 1 : height / available);
}

toggleTodo.addEventListener('click', () => {
	setNotesShare(todoPane.hidden ? expandedNotesShare : 1);
});
toggleNotes.addEventListener('click', () => {
	setNotesShare(notesPane.hidden ? expandedNotesShare : 0);
});
divider.addEventListener('pointerdown', (event) => {
	if (event.button !== 0 || event.target.closest('button')) return;
	resizePointerId = event.pointerId;
	divider.setPointerCapture(event.pointerId);
	panes.classList.add('panes--resizing');
	event.preventDefault();
	divider.focus();
});
divider.addEventListener('pointermove', (event) => {
	if (event.pointerId !== resizePointerId) return;
	const bottom = panes.getBoundingClientRect().bottom;
	resizeNotes(bottom - event.clientY - divider.offsetHeight / 2);
});
function finishResize(event) {
	if (event.pointerId !== resizePointerId) return;
	resizePointerId = null;
	panes.classList.remove('panes--resizing');
	if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
}
divider.addEventListener('pointerup', finishResize);
divider.addEventListener('pointercancel', finishResize);
divider.addEventListener('lostpointercapture', finishResize);
divider.addEventListener('keydown', (event) => {
	if (event.target !== divider) return;
	const height = notesShare * (panes.clientHeight - divider.offsetHeight);
	switch (event.key) {
		case 'ArrowUp': resizeNotes(notesShare === 0 ? minimumPaneHeight : height + 24); break;
		case 'ArrowDown': resizeNotes(notesShare === 1 ? height - minimumPaneHeight : height - 24); break;
		case 'Home': setNotesShare(1); break;
		case 'End': setNotesShare(0); break;
		case 'Enter': setNotesShare(notesPane.hidden ? expandedNotesShare : 0); break;
		default: return;
	}
	event.preventDefault();
});
setNotesShare(notesShare);

loadInitial();
connectEvents();
