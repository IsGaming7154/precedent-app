---
name: precedent-decisions
description: Look up what a team already decided about a topic, from Precedent's Decision Log, the decisions every new Jira epic is checked against. Use when someone asks "what did we decide about X?" or wants to know whether something was already decided.
---

# Precedent decisions

The Decision Log holds the team's trusted decisions: Confluence pages labelled `decision` and Precedent's own Decision Records (ids like `DR-3`). Precedent checks every epic against them.

## What did we decide about X?

1. Call `find-decisions` with the topic in a few words, for example `mobile API`.
2. Answer only from what it returns, never from memory or other sources. For each decision, quote its `statement`, give its `rationale` when it has one, its `owner` and `decidedAt`, and link its `title` to its `link`.
3. A decision made by an override only says that an epic goes ahead. The rule that was decided is in its `rationale`, so always give it.
4. If a decision has `supersedes`, say it replaced that earlier decision. Superseded decisions are never returned, so what you get is current.
5. If `decisions` is empty, say no decision on that topic is in the Decision Log, and give the `scanned` counts.

Recording a decision is done with the Precedent agent, where the user confirms each write.
