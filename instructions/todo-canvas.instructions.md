---
description: 'Track unaddressed items from multi-item requests in the todo canvas'
applyTo: '**'
---

# Todo Canvas Tracking

Use the `agent-plugin-todo-list` canvas to remember unfinished work, not to report progress. If a request has several parts and some will need follow-up, record those outstanding items. Don't add steps just to check them off or backfill work already finished.

- Open `agent-plugin-todo-list` with `instanceId: "todo-list"` and `{}` input for this session, regardless of its working directory. Supply `workspace` only when the user wants a shared list or asks to reopen an old workspace list.
- Check existing items with `list_items` before adding so you do not duplicate items already tracked.
- Use `add_item` for standalone follow-ups, and use `subitems` (or `parentId`) to group related subitems under a parent task.

When finishing tracked work:

- If you added an item and finished it while handling the **same user request**, remove just that item with `remove_item`, using the ID returned by `add_item`. Tool calls within the request do not start a new turn.
- Removing a group also removes its subitems. Only use this same-turn exception for a group if every remaining subitem also qualifies. Otherwise remove qualifying subitems individually and keep the group.
- For user-added items and items carried over from an earlier request, mark them complete with `update_item` (`completed: true`) so they remain visible. Mark a group complete only when all its subitems are finished.
- Any other removal requires an explicit user request. Never use `clear_completed` for same-turn cleanup; use it only when the user explicitly asks to clear completed work.
