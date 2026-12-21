# Precedent's Rovo actions

Precedent checks ("grills") a Jira epic against what the team already knows: past decisions, overlapping work, the people who own what it touches, and past incidents. The checking is split in two. **Actions fetch and write; they never reason.** They make no AI calls of their own. **The agent reasons:** it reads what the actions return and decides what conflicts.

Because of that split, every action is a plain tool that any agent can call. Each one runs as the person using it, so it only ever returns what that person can open in Jira and Confluence.

**How other agents use them:**
- **Agents built in Rovo Studio** can add Precedent's read-only tools through its `rovo:mcp` server, "Precedent". These are the four gather actions and `find-decisions`. ([Rovo MCP](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/): "exposes actions as tools that can be added to custom agents in Rovo Studio".)
- **Agents that use skills** can add the `precedent-decisions` skill, listed in Rovo Studio as `precdnt-precedent-decisions`. It is `find-decisions` plus instructions for answering "what did we decide about X?". ([Rovo Skill](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-skill/).)
- **The Precedent agent** uses all nine actions.

The write actions are not exposed through MCP or the skill. Rovo asks the user to Confirm each write in chat. A Studio automation or an MCP client can run tools with no one confirming, so the writes stay with the Precedent agent, where a person approves each one.

## Gather decision evidence (`gather-decision-evidence`) — reads

Given an epic's key (for example `KMOB-1`), returns the epic and the team's **trusted decisions**: Confluence pages labelled `decision` and Precedent's own Decision Records. Decisions that were later superseded are left out. Separately, it returns **suspected decisions**: unlabelled pages on the epic's topic that may record a decision nobody labelled. Each source comes with its id, title, link and text, plus counts of what was scanned. An agent uses it to check whether a piece of work goes against something already decided.

## Gather duplicate evidence (`gather-duplicate-evidence`) — reads

Given an epic's key, returns the open Jira issues elsewhere that match the words in the epic's summary. It leaves out the epic itself, its own children and finished work. Each issue comes with its summary, description, status, project, assignee and link, plus the words it searched for and a count. An agent uses it to spot work that is already being done.

## Gather owner evidence (`gather-owner-evidence`) — reads

Given an epic's key, returns the Jira components and project the epic touches and the people who own them. Owners come from Teamwork Graph teams first, and fall back to the Jira component or project lead. Each owner comes with what they own, where that came from, and whether they are already involved in the epic (reporter, assignee, watcher, or assignee of a child issue). An agent uses it to find people who should be in the loop but aren't.

## Gather incident evidence (`gather-incident-evidence`) — reads

Given an epic's key, returns the Confluence pages labelled `postmortem` that match the epic's topic, each with its id, title, link and full text, plus a count. An agent uses it to check whether the work could repeat a past incident, and whether it follows that incident's recommendation.

## Find decisions (`find-decisions`) — reads

Answers "what did we decide about X?". Given a topic in a few words (for example `mobile API`), it returns up to five current decisions that mention it, best match first. Each comes with its id, title, link, statement, owner, date and space. A Precedent record also gives its rationale, where it came from, and which earlier decision it replaced (`supersedes`). Superseded decisions are never returned, so the answer is always the current one. If nothing matches, it returns an empty list and how many decision pages and records it searched, so the agent can honestly say there is no decision.

## Record decision (`record-decision`) — writes (asks the user to confirm)

Records a decision made outside a grill, for example in a chat or by another agent, in the space's Decision Log page. Every later grill then checks epics against it. It needs a title, the decision statement and the rationale. Optionally it takes `supersedes`, the id of one earlier decision this replaces, and `space`. The person running it becomes the decision's owner, and its source reads "recorded in Rovo by <name>". The input can't set either. It supersedes only the decision it names, and only one that is still active and that the person can open. The old decision is kept and linked, never edited or deleted. If the same decision is sent twice, it returns the existing record instead of writing a second one. It returns the new record's id, title and Decision Log link, or a list of errors to fix.

## Save verdict (`save-verdict`) — writes (asks the user to confirm)

Given an epic's key and the agent's verdict as JSON (a list of conflicts, each citing its evidence), it checks the verdict and stores it, so it appears in Precedent's panel on the epic. Every check uses Precedent's own data:
- Every source cited must be one the gather actions returned for this epic.
- Every quote must appear word for word in that source.
- Titles and links come from Precedent's data, never from the agent.

Conflicts resolved on an earlier grill keep their resolution. It returns the stored conflicts with their ids, or the exact errors to fix.

## Resolve conflict (`resolve-conflict`) — writes (asks the user to confirm)

Given an epic's key, a conflict id and a resolution, it settles one conflict.
- **Accept** keeps the decision.
- **Update** means the author will change the epic; the next grill checks the change.
- **Override** goes ahead anyway and needs the user's own reason. For a decision, an override writes a new Decision Record, marks the old decision superseded, and mentions the old decision's owner on the epic.
- **Confirm** or **dismiss** settles a suspected decision.
- **Involve** adds an owner as a watcher of the epic.

It returns the conflict's new status and any new decision's link.

## Build context brief (`build-context-brief`) — writes (asks the user to confirm)

Given the key of an epic whose grill has cleared, it creates or updates that epic's Context Brief: a Confluence page that lists what was decided, what was overridden and why, related work, the people involved and past incidents, each linked to its source. The page is linked from the epic and written as the user, so Confluence's own permissions apply. It returns the page's title and link, or the conflicts still left open.
