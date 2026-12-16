---
name: manage-agent-customization
description: Find the right amunger plugin source repository and maintain classification metadata when adding, modifying, or relocating plugin customizations.
user-invocable: true
---

# Manage Agent Customizations

Before changing a plugin command, skill, instruction, or other customization:

1. Inspect installed plugin manifests and consider plugins whose repository is owned by `amunger`. Use installed copies only to discover the source repository; never edit an installed or cached copy.
2. Choose the source repository:
   - `agent-plugin` is the default for stable, broadly useful instructions and skills.
   - `agent-lab` is for experimental, fast-changing, or heavy explicit-only workflows.
   - `agent-customizations` is for sensitive or otherwise private-only guidance.
3. Treat the current workspace as strong evidence when it is one of those plugin repositories and its Git remote matches. Otherwise, look for the chosen repository in a sibling directory and verify its remote.
4. If no source checkout exists, recommend cloning `amunger/<repository>` beside the current workspace and opening or working in that checkout. Explain any extra authentication or cross-repository steps instead of editing the installed copy.
5. Search the chosen repository for related customizations before adding a new one, then follow its layout, documentation, versioning, and validation conventions.

If repository ownership or the public, experimental, or private classification is unclear, ask the user before making changes.

Keep skill content minimal and focused on tasks and outcomes. Clarification is fine, but do not expand points unnecessarily or add your own guidance or guardrails without a demonstrated reason. Prefer general guidance over prescribed procedures unless specificity is necessary, and reference existing skills instead of repeating their workflows.

## Maintenance classification

The catalog helps maintainers retire guidance that gets in the agent's way once the model or built-in workflow improves. Categories distinguish what would make a customization unnecessary. A better model can eliminate a workaround, but it doesn't change a team policy or a personal preference.

When the source repository contains `customization-catalog.json`, use its category and integration role definitions. Keep maintenance metadata there, not in runtime frontmatter or prompt bodies.

Choose one category based on why the customization is still needed. If it only compensates for a demonstrated model limitation, use `model-workaround`. If even an ideal model would need a capability missing from the built-in workflow, use `workflow-enhancement`.

Record integration separately so maintainers can see which workflows would be affected by removal. Use repository-relative paths in `uses` for dependencies and `usedBy` for their callers.

For every source customization file under `commands/`, `instructions/`, or `skills/`, maintain one catalog entry containing:

- its repository-relative `path`;
- its primary `category`;
- its `integrationRole`;
- a `rationale` explaining why it is retained;
- the events in `reviewOn` that should trigger reassessment;
- a concrete `retirementTest`;
- the `lastReviewed` date.

Supporting examples and assets belong to their parent customization and do not need separate entries. When adding, renaming, moving, deleting, or composing a customization, make the matching catalog change. When behavior, motivation, or integration changes, reassess the entry rather than only updating its date.

Before finishing:

- Verify every catalog path exists.
- Verify every source customization has exactly one entry and no removed file remains listed.
- Verify each category is defined by the catalog.
- Verify each integration role is defined by the catalog.
- Verify every `uses` and `usedBy` path exists in the catalog and the relationships are reciprocal.
- Reassess `model-workaround` entries after major model changes.
- Reassess `workflow-enhancement` entries after major model or vanilla workflow changes.
- Reassess `team-workflow` entries only against the applicable organizational policy, not model quality alone.

## Publishing

Keep changes local by default and let the user know when they're ready to be pushed.

Any request to send changes to the remote or publish them means the user expects to get those changes by running **Update Plugins** on another machine. That requires the changes and a newer plugin manifest version on remote `main`. A feature branch or open PR alone isn't enough.
