# Agent Plugin

Personal agent customizations packaged as a Copilot plugin for use across repositories and machines.

## Components

| Component | Location | Included example |
| --- | --- | --- |
| Instructions | `instructions/` | Language guidance, customization maintenance, long-response summaries, and pull request guidance |
| Slash commands | `commands/` | `/keep-going` |
| Skills | `skills/` | Disk cleanup, code reviews, agent Q&A, GitHub notification triage, merge readiness, plugin customization routing, telemetry guidance, direct Kusto REST querying, and persistent Agents background updater setup |
| Canvas extensions | `extensions/` | Compact sidebar todo list (`agent-plugin-todo-list`) and PR Caretaker (`github-pr-caretaker`) |
| MCP apps | `mcp/` | Disk cleanup review |

The `extensions/agents-build-background` project is installed by the
`setup-agents-build-background` skill. It refreshes the Agents background after
VS Code Insiders starts whenever the active build metadata changes, and updates
the background settings through the VS Code configuration API.

The `rules` entry in `plugin.json` maps plugin instructions to the `instructions/` directory. Keep the root manifest in the Copilot plugin format unless the component layout is deliberately migrated to another plugin specification.

## PR Caretaker

Ask **Open PR Caretaker for https://github.com/owner/repo/pull/123**. The
canvas starts on demand and uses the agent host's authenticated GitHub CLI
(`gh`) to read checks, review threads, merge status and recent activity.
It refreshes open PRs every 90 seconds while visible. Use a separate panel
for each PR. No checkout of the PR repository is required.

The canvas is read-only. **Maintain**, **Merge if unchanged**, **Get it merged**,
**Sync status** and **Take over** copy requests to paste into a chat that supports
Agent Merge. The unchanged request includes the displayed commit SHA. Agent
Merge settings are a chat-provided snapshot, not live GitHub data. Pausing or
closing the panel does not disable automation.

The canvas takes `{ "url": "https://github.com/owner/repo/pull/123" }`.
`get_state` reads the panel snapshot, `refresh` fetches GitHub again, and
`record_automation` displays the settings from `get_artifact_status`. Panel
data stays in memory. Run `node --test extensions/pr-caretaker/test/pr-caretaker.test.mjs`
for offline checks.

## Todo canvas

The todo canvas tracks work that still needs attention, not a history of steps
the agent took. By default, todos and notes belong to the Copilot session: resume
the session in another directory and the list follows; start another session in
the same directory and it gets its own list. To share a list across sessions,
open the canvas with an explicit `workspace` path or list name. Existing
workspace lists remain available by their original paths; they are not migrated.
The agent can read notes with `list_items`, but its canvas actions cannot edit
notes or move items. You can still edit notes and drag items in the canvas.
If the agent adds a todo and finishes it within the same user request, it removes
just that todo. Items you added or that carried over from earlier requests stay
visible as completed. Clearing completed work in bulk always requires your request.
Checking or unchecking a group applies to all its subitems; reopening a subitem
also reopens its group. **Clear completed** removes completed items and subitems.
Double-click item text (or press Enter/F2 while focused) to edit; the checkbox
and Remove button are hidden during editing. Use the drag handle to move items.
Drop a subitem on the add-input area or the empty space below all items to
promote it to a top-level item.
Notes defaults to one-third of the available height. Drag the divider to resize;
either pane collapses below 64px. Use the Todo twistie beside Clear completed
or the Notes divider button to collapse or restore the respective pane.
The Todo twistie remains available when its pane is collapsed.
The focused divider also supports arrow keys
to resize, Home/End to maximize Notes/Todo, and Enter to toggle Notes.
The Notes area has a padded, rounded composer-style border, wraps text,
scrolls independently, and saves automatically.
Save failures appear in the error
banner; unsaved notes trigger a warning before leaving.

Run `node extensions\todo-list\preview.mjs` for a loopback preview of the current
checkout, scoped to the current working directory. Restart the preview after
source changes. Run `node --test extensions\todo-list\test\todo-list.test.mjs`
for store and HTTP tests, and
`node --test extensions\todo-list\test\browser.test.mjs` for browser tests
(Microsoft Edge, or `MCP_APP_BROWSER`).

[Long-response guidance](instructions/final-response-summary.instructions.md) requires final responses exceeding roughly 30 rendered screen lines to end with a clearly marked, short TL;DR answering the main query or giving the final conclusion, so the reader can quickly recover the chat's context.

[`/agent-plugin:create-pr`](skills/create-pr/SKILL.md) checks branch names and defaults to latest main plus current-session changes, asking before changing published branches or including inherited related work.

`/agent-plugin:code-review-alpha` is the original all-in-one review. `/agent-plugin:code-review-bravo` runs eight independent specialist reviewers covering behavior, architecture, runtime, maintainability, performance, tests, product fit, and scope. An additional advisory consolidation agent examines all reviews and proposes grouped findings and coherent root-cause fixes, including changes at a different scale than individual reviewers suggested. The current top-level agent then independently synthesizes the original reviews plus those notes. Its final report credits every contributing reviewer and records each comment's disposition and action, distinguishing accepted recommendations from fixes actually implemented. Performance review includes worst-case external-call latency and whether its impact is bounded. The product skeptic challenges necessity, product consistency, and alternatives using evidence rather than personal preference. Bravo includes optional model-family suggestions, with a contrasting family recommended for consolidation when authorized and supported; the final synthesis stays in the current top-level model. Configured subagent preferences remain the default unless explicit model selection is requested. The eight specialist templates and consolidation template remain private implementation details.

`/agent-plugin:codereview-pocock` is independently invocable and adapts [Matt Pocock's code-review skill](https://github.com/mattpocock/skills/blob/main/skills/engineering/code-review/SKILL.md). Standalone runs use independent Standards and Spec reviewers, reporting the axes separately without cross-axis reranking. Repository standards override the code-smell baseline, and smells remain evidence-backed heuristics rather than automatic violations. It supports fixed-point, PR, and session/work-in-progress scopes without requiring upstream's tracker setup command. See [third-party notices](THIRD_PARTY_NOTICES.md) for attribution and license details.

Both workflows use built-in Copilot delegation for reviewers and consolidation, without a separate provider-attestation or routing-approval step. Intentional or known BYOK and external-provider routes are prohibited, but missing provider metadata alone does not block the review. The shared policy documents concrete CLI environment and SDK provider-configuration checks without treating a shell environment as proof of the running host's routing. When concrete version selection is authorized, default to the highest available version within each selected family and tier rather than a stale example; explicit pins and routing constraints take precedence. This is a workflow policy, not a programmatic routing lock or independent guarantee about hidden host configuration.

Bravo checks for changes unrelated to the goal, recommending description corrections for intended but unexplained scope, removal or splitting for unrelated code, or author clarification. Its synthesis separates necessary current-PR corrections from optional follow-up PR opportunities and alternative approaches that could reshape the PR; optional redesign is not treated as a defect or merge blocker.

[`/agent-plugin:review-queue`](skills/review-queue/SKILL.md) finds VS Code PRs needing your review across repositories without a pasted list. Ask for the backlog, request reviews, or say “Run Delta on the team's PRs and approve if no issues.” Approvals require an explicit request and are pinned to the reviewed revision after rechecking eligibility. No review history is stored. Requires PowerShell 7, `gh` and access to the engineering repository and service.

[`/agent-plugin:code-review-charlie`](skills/code-review-charlie/SKILL.md) adds explicit judgment of behavioral assumptions, subjective tradeoffs, net benefit, and relevant history, plus issue reproduction and fix/regression verification around Bravo. Feedback stays local until the user authorizes publication or approval, and the response ends with an approval, conditional approval, needs-work, or rejection verdict.

[`/agent-plugin:code-review-delta`](skills/code-review-delta/SKILL.md) is the quick, single-reviewer alternative. It compares the diff with the PR's stated or original purpose and flags unexplained changes to what runs, who gets access, where data goes, or which protections apply. On large PRs it reads data-sharing, permission, and execution changes first. A documented operational handoff isn't a finding unless it weakens a protection or is unrelated to the PR. Routine version bumps from the usual vetted source get a manifest and lockfile check, not a package audit. Delta does not run the code or assess general correctness.

`/agent-plugin:notification-triage` reviews the GitHub notification inbox using conservative, versioned rules. It can automatically mark narrowly proven-safe threads Done, including PRs awaiting automatic merge after your final approval and informational issue updates when you are not assigned and no question or request needs your response. It independently reviews other suggestions and requires confirmation before acting on those suggestions. It uses the GitHub CLI and native Windows PowerShell; GitHub authentication needs the `notifications` scope.

`/agent-plugin:agent-qa` searches a private issue board for prior solutions when a skill or agent workflow is blocked. It records a free-form question when no useful answer exists, uses issue closure as the verified-resolution signal, and connects reusable outcomes back to skill maintenance. It also handles requests to investigate, answer, or help with an existing board issue directly, posts guidance or additional diagnostic evidence, and reports the likely outcome tersely. Both workflows can be selected implicitly from the task; no separate answering skill is needed.

`/agent-plugin:prepare-verification` outlines the target, checks, success criteria, and limitations, then schedules verification through an available automation provider. It asks when to run if no time was supplied. The automation carries the full plan, disables its schedule before its first attempt, and deletes itself afterward, including failed or blocked attempts. Providers without native one-shot scheduling use a first-occurrence-matched recurring schedule only when supported; unsupported times are reported rather than silently approximated. Interrupted attempts may leave a disabled automation for cleanup. There is no verification MCP server or approval card.

`/agent-plugin:migrate-agent-host-tunnel` guides Windows migrations from the legacy
Agent Host-specific tunnel to the regular VS Code tunnel or its persistent
service. It verifies process-tree shutdown, preserves working registrations,
handles proven orphan/stale-state failures, and checks fresh Agent Host messages
separately from relay connectivity. Insiders updates and reboot persistence are
explicit follow-up checks, not assumed consequences of installing the service.

The Rust instructions are sourced from [github/awesome-copilot](https://github.com/github/awesome-copilot/blob/main/instructions/rust.instructions.md). See `THIRD_PARTY_NOTICES.md` for license details. Awesome Copilot does not currently provide framework-neutral TypeScript instructions, so this repository includes its own general-purpose TypeScript guidance rather than applying its MCP, Azure Functions, or Playwright instructions to every TypeScript project.

## Disk cleanup app

Ask for disk cleanup or invoke `/agent-plugin:disk-cleanup`; no root selection is
required. The default scope is the full current inspection host across its local
drives. It checks capacity first and focuses on drives **over 80% used**, highest
usage percentage first; other drives remain secondary. If none exceeds 80%, it
looks across all local drives for high-impact cleanup locations. Exactly 80% does
not trigger prioritization, and an explicitly narrower scope is honored. Network
shares and other hosts are not scanned by default; coverage gaps are reported.
This discovery default never expands a cleanup confirmation beyond selected paths.
The skill is available for automatic invocation as well as explicit use.
The agent measures directories, verifies their purpose and preservation evidence,
and presents compact rows with sizes, inactivity and risk status.

Old worktrees are investigated first and combined into one entry and checkbox per
canonical `repositoryPath`, ranked by combined size before caches and other
artifacts. Checking a repository selects all its reviewed candidate worktrees,
not the main checkout or unreviewed worktrees. Details lists each member's full
path, size, activity, safety evidence and recovery procedure. Any risky member
makes its repository entry risky. **Select recoverable** only adds entries whose
members are all recoverable, never part of a repository.

Worktrees qualify after **more than 7 days** of inactivity when removal is
recoverable, or **more than 30 days** with an explicit possible-data-loss warning.
Commit age and stale remote-tracking refs do not establish inactivity or safety.
All selections start unchecked. Parent/child overlap is rejected to avoid double
counting and ambiguous removal scope. Reproducible build artifacts, caches and
dependency trees are also supported.

**Clean up selected** uses the MCP Apps `ui/message` API to hand a user prompt to
the current chat. The prompt contains only "Confirmed cleanup for the following
entries:" and the selected directory paths, one per line, retaining review context
in the same chat. The host may require pressing Send in the composer.
Predictable preservation questions are resolved before selection. Selecting entries
and clicking **Clean up selected** is the only confirmation for their described
scope; risk labels and Details are informational, with no acknowledgement checkbox.
The server and app cannot delete anything: the agent rechecks only selected paths
before acting. Unknown or newly discovered risks block affected entries, not
unrelated safe selections. If review context is unavailable, the agent must not
guess. Worktree removal preserves branches.

The bundled stdio server is registered through [.mcp.json](.mcp.json) and requires
Node.js 22+ on the plugin host. Bundles under [mcp/dist](mcp/dist) are checked in, so
plugin installation needs no npm install or dependency download. Enable/trust the
`disk-cleanup` server if VS Code prompts, then start a new chat after updating.
Remote sessions inspect the MCP server's machine, not necessarily the computer
displaying the app.

This workflow moved from `amunger/agent-lab` in Agent Plugin 0.1.45. Update Agent Lab
to 0.2.1 or newer as well if both are installed, so only Agent Plugin registers the
cleanup tools and skill.

### Develop and preview the cleanup app

```powershell
npm ci
npm run build
npm run check
npm test
npm run test:app
npm run preview
```

Browser tests use installed Microsoft Edge or the executable specified by
`MCP_APP_BROWSER`. The loopback preview uses illustrative data and captures the
cleanup prompt instead of sending it to a chat or deleting files. Open the printed
URL and stop the server when finished. Its self-contained HTML can also be saved
and opened offline.

When changing app code, rebuild and include generated bundles with the source.
Runtime dependency licenses are collected in
[mcp/dist/THIRD_PARTY_LICENSES.txt](mcp/dist/THIRD_PARTY_LICENSES.txt).

## Maintenance classification

Use `customization-catalog.json` to find guidance that may no longer be needed. For example, after a model upgrade, review workarounds for limitations the model may have overcome. Each command, instruction, and skill has a category explaining why it is retained, a `reviewOn` list of triggers, and a `retirementTest` describing when to remove it. Its integration role and dependencies identify other workflows that removal could affect.

| Category | Purpose |
| --- | --- |
| `personal-preference` | Matches how the plugin owner prefers to interact or work |
| `team-workflow` | Satisfies an organizational policy, convention, or operating constraint |
| `model-workaround` | Compensates for a demonstrated model limitation |
| `workflow-enhancement` | Adds rigor, capability, or automation missing from the vanilla workflow |
| `plugin-management` | Supports plugin and customization authoring, diagnostics, versioning, publishing, or source maintenance |
| `reference-utility` | Provides domain knowledge or an operational utility without primarily expressing behavioral policy |

| Integration role | Meaning |
| --- | --- |
| `standalone` | Operates independently rather than primarily as part of another customization |
| `orchestrator` | Coordinates named component customizations into a larger workflow |
| `component` | Primarily supports an orchestrator, even when it can also be invoked directly |

The catalog is maintenance metadata rather than runtime guidance, so classifications are not duplicated in customization frontmatter. The `manage-agent-customization` skill defines how to choose categories and requires catalog entries to stay synchronized as customizations change.

## Install in VS Code

1. Run **Chat: Install Plugin From Source** from the Command Palette.
2. Enter this repository's HTTPS or SSH Git URL.
3. Review the plugin contents and confirm installation.
4. Open **Chat: Open Customizations** to inspect the installed components or disable the plugin.

The plugin is installed in the current VS Code user profile and is available across workspaces where it is enabled.

## Install in Copilot CLI

```shell
copilot plugin install amunger/agent-plugin
copilot plugin list
```

## Update

1. Change the customization files.
2. Increment `version` in `plugin.json`.
3. Commit and push the changes.

In VS Code, run **Extensions: Check for Extension Updates** for an immediate check, or allow automatic extension updates to discover the new version. In Copilot CLI, run:

```shell
copilot plugin update agent-plugin
```

For a local development installation, reinstall the local path because Copilot CLI caches plugin contents:

```shell
copilot plugin install .
```

## Security

Plugin skills and hooks can execute code or expose tools. Review every change before updating installed copies. Do not commit credentials; reference environment variables or secure input mechanisms instead.
