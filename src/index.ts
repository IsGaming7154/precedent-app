import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { briefBlocked, buildContextBrief, findDecisions, gateCheck, gatherDecisionEvidence, gatherDuplicateEvidence, gatherIncidentEvidence, gatherOwnerEvidence, readVerdict, recordDecision, resolveConflict, saveVerdict } from './core';
import { addGate, currentUser, forgeWorkspace, gateProjects, gateWorkspace, loadDemoStep, recordDeletedIssue, resetDemo, setGate } from './forge';

export const issueDeleted = recordDeletedIssue;

const resolver = new Resolver();

// Wrapped: a bare null comes back to the panel as {}.
// blocked: why Generate Context Brief is off ('' when the grill has cleared), from the same core check the action runs.
resolver.define('getVerdict', async ({ context }) => {
  const key = context.extension.issue.key;
  const [verdict, brief, grillingSince] = await Promise.all([readVerdict(forgeWorkspace, key), forgeWorkspace.brief(key), kvs.get<number>(`grilling:${key}`)]);
  return { verdict, brief, blocked: briefBlocked(verdict), grillingSince: grillingSince ?? 0 };
});
// Jira can reload the panel's iframe when Rovo chat opens, which kills the panel's poll, so the
// grill start is kept in storage and a reloaded panel picks the poll back up.
resolver.define('grillStarted', async ({ context }) => {
  await kvs.set(`grilling:${context.extension.issue.key}`, Date.now());
  return { ok: true };
});
resolver.define('buildBrief', async ({ context }) => {
  const res = await buildContextBrief(forgeWorkspace, context.extension.issue.key, await currentUser());
  return res.ok ? { ok: true, brief: res.brief } : res;
});
resolver.define('resolveConflict', async ({ payload, context }) => {
  const res = await resolveConflict(forgeWorkspace, context.extension.issue.key, String(payload.conflictId), String(payload.resolution), await currentUser(), payload.reason);
  // The panel re-reads through readVerdict, so nobody is handed contents they can't open.
  return res.ok ? { ok: true, warning: res.warning } : res;
});

export const handler = resolver.getDefinitions();

// The admin page has its own resolver, so the issue panel can't reach the reset or the Gate toggles.
const admin = new Resolver();
admin.define('loadDemoStep', ({ payload }) => loadDemoStep(Number(payload.step ?? 0)));
admin.define('resetDemo', async () => ({ log: await resetDemo() }));
admin.define('gateProjects', async () => ({ projects: await gateProjects() }));
admin.define('setGate', async ({ payload }) => (await setGate(String(payload.project), Boolean(payload.on)), { ok: true }));
admin.define('addGate', async ({ payload }) => addGate(String(payload.project)).catch((e) => ({ ok: false, message: String(e) })));
export const adminHandler = admin.getDefinitions();

// jira:workflowValidator: https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-validator/
// Fails closed: if the check itself breaks, the transition is held with a message saying so.
export async function gateValidator({ issue }: { issue: { key: string } }) {
  try {
    const g = await gateCheck(gateWorkspace, issue.key);
    return g.pass ? { result: true } : { result: false, errorMessage: g.message };
  } catch (e) {
    console.error(e);
    return { result: false, errorMessage: `Precedent could not check ${issue.key} (${e}). Try again, or ask a Jira admin to switch the Precedent gate off for this project.` };
  }
}

// Rovo actions: fetch and write only. Errors go back as data so the agent can correct itself.
type ActionPayload = {
  epicKey?: string;
  verdict?: string;
  conflictId?: string;
  resolution?: string;
  reason?: string;
  title?: string;
  statement?: string;
  rationale?: string;
  supersedes?: string;
  space?: string;
  topic?: string;
  context?: { jira?: { issueKey?: string } };
};

async function action(payload: ActionPayload, run: (epicKey: string) => Promise<unknown>) {
  // The LLM-supplied key wins when it looks like one; otherwise fall back to the issue the user is viewing.
  const epicKey = /^[A-Z][A-Z0-9_]*-\d+$/.test(payload.epicKey ?? '') ? payload.epicKey! : payload.context?.jira?.issueKey;
  if (!epicKey) return { ok: false, errors: ['epicKey must be a Jira issue key like KMOB-1'] };
  return safe(() => run(String(epicKey)));
}

async function safe(run: () => Promise<unknown>) {
  try {
    return await run();
  } catch (e) {
    console.error(e);
    return { ok: false, errors: [String(e)] };
  }
}

export const gatherDecisionEvidenceAction = (payload: ActionPayload) => action(payload, (key) => gatherDecisionEvidence(forgeWorkspace, key));
export const gatherDuplicateEvidenceAction = (payload: ActionPayload) => action(payload, (key) => gatherDuplicateEvidence(forgeWorkspace, key));
export const gatherOwnerEvidenceAction = (payload: ActionPayload) => action(payload, (key) => gatherOwnerEvidence(forgeWorkspace, key));
export const gatherIncidentEvidenceAction = (payload: ActionPayload) => action(payload, (key) => gatherIncidentEvidence(forgeWorkspace, key));

export const saveVerdictAction = (payload: ActionPayload) =>
  action(payload, async (key) => {
    const res = await saveVerdict(forgeWorkspace, key, payload.verdict ?? '');
    if (!res.ok) return res;
    // Read back as the user: a carried-over conflict they can't open comes back without its id.
    const { conflicts } = (await readVerdict(forgeWorkspace, key))!;
    return {
      ok: true,
      saved: `${conflicts.filter((c) => c.status === 'open').length} open conflict(s) stored for ${key}; earlier resolutions carried over`,
      conflicts: conflicts.map((c) => ({ id: c.id, status: c.status })),
    };
  });

export const resolveConflictAction = (payload: ActionPayload) =>
  action(payload, async (key) => {
    const res = await resolveConflict(forgeWorkspace, key, String(payload.conflictId ?? ''), String(payload.resolution ?? ''), await currentUser(), payload.reason);
    if (!res.ok) return res;
    // A Confirm gives the conflict a new id: it now cites the new Decision Record.
    const conflictId = res.conflictId ?? payload.conflictId;
    const c = res.verdict.conflicts.find((x) => x.id === conflictId)!;
    return { ok: true, conflictId, status: c.status, tier: c.tier, newDecision: res.record && { id: res.record.id, title: res.record.title, link: res.record.link }, warning: res.warning };
  });

export const buildContextBriefAction = (payload: ActionPayload) =>
  action(payload, async (key) => {
    const res = await buildContextBrief(forgeWorkspace, key, await currentUser());
    return res.ok ? { ok: true, title: res.content.title, link: res.brief.link, updated: res.brief.at } : res;
  });

// Written as the person running it (currentUser, from Jira); only these five inputs reach the core.
export const recordDecisionAction = (p: ActionPayload) =>
  safe(async () => {
    const res = await recordDecision(forgeWorkspace, { title: p.title, statement: p.statement, rationale: p.rationale, supersedes: p.supersedes, space: p.space }, await currentUser());
    if (!res.ok) return res;
    const r = res.record;
    return {
      ok: true,
      record: { id: r.id, title: r.title, link: r.link },
      ...(r.supersedes && { superseded: r.supersedes }),
      ...(res.existing && { note: 'This decision was already recorded; nothing new was written.' }),
    };
  });

export const findDecisionsAction = (p: ActionPayload) => safe(() => findDecisions(forgeWorkspace, p.topic));
