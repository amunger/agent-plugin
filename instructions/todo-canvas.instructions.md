---
description: 'Track unaddressed items from multi-item requests in the todo canvas'
applyTo: '**'
---

# Todo Canvas Tracking

When the user asks for multiple items or tasks in a conversation and not all of them are addressed in the current turn, record the remaining items in the `agent-plugin-todo-list` canvas:

- Open `agent-plugin-todo-list` (with `instanceId: "todo-list"` and `{}` input to scope to the current workspace) if it is not already open in this session.
- Check existing items with `list_items` before adding so you do not duplicate items already tracked.
- Use `add_item` for standalone follow-ups, and use `subitems` (or `parentId`) to group related subitems under a parent task.
- Mark finished items with `update_item` (`completed: true`) so they remain visible. Mark a group complete only when all of its subitems are finished.
- Use `remove_item` or `clear_completed` only when the user explicitly asks to remove items or clear completed work.
