import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContextBrief, epicHash, findDecisions, gateCheck, gatherDecisionEvidence, gatherDuplicateEvidence, gatherIncidentEvidence, gatherOwnerEvidence, readVerdict, recordDecision, resolveConflict, saveVerdict } from '../src/core.ts';
import { fakeWorkspace } from '../src/fake.ts';
import { demoPeople, kestrel } from '../src/kestrel.ts';

const EPIC = 'KMOB-1'; // "MOB-31" in the PRD: the GraphQL gateway epic

async function adr007(ws = fakeWorkspace(kestrel)) {
  const res = await gatherDecisionEvidence(ws, EPIC);
  assert.ok(res.ok);
  return res.trusted.find((e) => e.title.startsWith('ADR-007'))!;
}

const conflict = (sourceId: string) => ({
  lens: 'decision',
  tier: 'trusted',
  claim: 'The epic introduces a GraphQL gateway for mobile, which ADR-007 rejected.',
  rationale: 'CDN caching of BFF responses cut mobile p95 latency by 40%.',
  decidedAt: '14 Mar 2026',
  owner: 'Kuldeep Takhi (Platform)',
  evidence: [{ sourceId, excerpt: 'We will not introduce a GraphQL gateway for mobile.' }],
});

test('Decision lens returns ADR-007 as trusted evidence for the GraphQL epic, with scan counts', async () => {
  const res = await gatherDecisionEvidence(fakeWorkspace(kestrel), EPIC);
  assert.ok(res.ok);
  assert.equal(res.epic.summary, 'Replace mobile REST API with a GraphQL gateway');
  assert.deepEqual(res.scanned, { decisionPages: 8, decisionRecords: 0, suspectedPages: 1 });
  const hit = res.trusted.find((e) => e.title.startsWith('ADR-007'))!;
  assert.match(hit.text, /will not introduce a GraphQL gateway/);
  assert.match(hit.link, /^https:/);
  // The unlabelled sync notes and the postmortem are not trusted decisions.
  assert.ok(!res.trusted.some((e) => /sync notes|INC-42/.test(e.title)));
});

test('empty workspace: no evidence, and a clear verdict keeps its scan counts', async () => {
  const ws = fakeWorkspace({ pages: [], issues: kestrel.issues });
  const res = await gatherDecisionEvidence(ws, EPIC);
  assert.ok(res.ok);
  assert.deepEqual([res.trusted, res.suspected, res.scanned], [[], [], { decisionPages: 0, decisionRecords: 0, suspectedPages: 0 }]);
  const saved = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'ready', conflicts: [] }));
  assert.ok(saved.ok);
  assert.deepEqual(
    [saved.verdict.conflicts, saved.verdict.scanned],
    [[], { decisionPages: 0, decisionRecords: 0, suspectedPages: 0, openIssues: 2, owners: 0, ownersFrom: 'unknown: no Jira lead found and Teamwork Graph returned nothing', postmortems: 0 }],
  );
});

test('unknown epic is an error, not an empty result', async () => {
  assert.deepEqual(await gatherDecisionEvidence(fakeWorkspace(kestrel), 'NOPE-9'), { ok: false, errors: ['Epic NOPE-9 not found'] });
});

test('save-verdict accepts a valid verdict, stores it, and takes link and title from the scan', async () => {
  const ws = fakeWorkspace(kestrel);
  const source = await adr007(ws);
  const res = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [{ ...conflict(source.sourceId), link: 'https://evil.example' }] }));
  assert.ok(res.ok);
  const [c] = res.verdict.conflicts;
  assert.deepEqual([c.id, c.status, c.evidence[0].link, c.evidence[0].title], [`decision:${source.sourceId}`, 'open', source.link, source.title]);
  assert.match(res.verdict.epicHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(await ws.getVerdict(EPIC), res.verdict);
});

test('save-verdict accepts a quote that differs from the page only in case, spacing and punctuation', async () => {
  const ws = fakeWorkspace(kestrel);
  const c = conflict((await adr007(ws)).sourceId);
  c.evidence[0].excerpt = '“we will NOT introduce a  GraphQL gateway\nfor mobile”';
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [c] }))).ok);
});

test('save-verdict rejects malformed agent output and stores nothing', async () => {
  const ws = fakeWorkspace(kestrel);
  const good = conflict((await adr007(ws)).sourceId);
  const withConflict = (c: object) => JSON.stringify({ overall: 'conflicts', conflicts: [c] });
  const cases: [string, string, RegExp][] = [
    ['not JSON', 'ADR-007 conflicts', /not valid JSON/],
    ['missing overall', JSON.stringify({ conflicts: [] }), /overall must be/],
    ['missing conflicts', JSON.stringify({ overall: 'ready' }), /conflicts must be an array/],
    ['missing field', withConflict({ ...good, rationale: undefined }), /rationale is required/],
    ['bad overall enum', JSON.stringify({ overall: 'maybe', conflicts: [] }), /overall must be/],
    ['bad lens enum', withConflict({ ...good, lens: 'vibes' }), /lens must be/],
    ['bad tier enum', withConflict({ ...good, tier: 'certain' }), /tier must be/],
    ['unbounded text', withConflict({ ...good, claim: 'x'.repeat(501) }), /claim is longer than 500/],
    ['unbounded payload', JSON.stringify({ overall: 'ready', conflicts: [], pad: 'x'.repeat(50_000) }), /at most 50000/],
    ['unscanned source', withConflict({ ...good, evidence: [{ sourceId: '999', excerpt: 'made up' }] }), /"999" is not a scanned source/],
    ['punctuation-only quote', withConflict({ ...good, evidence: [{ sourceId: good.evidence[0].sourceId, excerpt: '...' }] }), /not a word-for-word quote/],
    ['invented quote', withConflict({ ...good, evidence: [{ sourceId: good.evidence[0].sourceId, excerpt: 'GraphQL is banned company-wide forever.' }] }), /not a word-for-word quote/],
    ['no evidence', withConflict({ ...good, evidence: [] }), /evidence must have 1 to 5/],
    ['ready with conflicts', JSON.stringify({ overall: 'ready', conflicts: [good] }), /exactly when conflicts is empty/],
    ['same decision twice', JSON.stringify({ overall: 'conflicts', conflicts: [good, good] }), /two conflicts cite decision:/],
  ];
  for (const [name, raw, expected] of cases) {
    const res = await saveVerdict(ws, EPIC, raw);
    assert.ok(!res.ok, `${name} should be rejected`);
    assert.match(res.errors.join('; '), expected, name);
  }
  assert.equal(await ws.getVerdict(EPIC), null);
});

test('a page too long to send whole is flagged, and blocks a "ready" verdict but not a conflict', async () => {
  const long = { title: 'ADR-099: Long decision', labels: ['decision'], body: ['x'.repeat(19_990), 'We will not ship GraphQL.'] };
  const ws = fakeWorkspace({ pages: [...kestrel.pages, long], issues: kestrel.issues });
  const res = await gatherDecisionEvidence(ws, EPIC);
  assert.ok(res.ok);
  const cut = res.trusted.find((e) => e.title === long.title)!;
  assert.equal(cut.truncated, true);
  assert.ok(!res.trusted.find((e) => e.title.startsWith('ADR-007'))!.truncated);
  const ready = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'ready', conflicts: [] }));
  assert.ok(!ready.ok);
  assert.match(ready.errors.join('; '), /cannot save "ready": "ADR-099: Long decision" is longer than/);
  const c = conflict((await adr007(ws)).sourceId);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [c] }))).ok);
});

test('a viewer who cannot open a cited decision sees the conflict, not its contents', async () => {
  const ws = fakeWorkspace(kestrel);
  const c = conflict((await adr007(ws)).sourceId);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [c] }))).ok);
  assert.deepEqual((await readVerdict(ws, EPIC))!.conflicts[0].evidence[0].excerpt, c.evidence[0].excerpt);
  const outsider = { ...ws, canView: async () => false };
  const [hidden] = (await readVerdict(outsider, EPIC))!.conflicts;
  assert.deepEqual(
    [hidden.restricted, hidden.claim, hidden.rationale, hidden.owner, hidden.decidedAt, hidden.evidence],
    [true, '', '', '', '', []],
  );
  assert.equal(await readVerdict(outsider, 'KAPI-1'), null);
});

const KULDEEP = 'acc-kuldeep';
const ISHAN = { accountId: 'acc-ishan', name: 'Ishan' };
const REASON = 'Persisted queries are now standard in our client stack, so GraphQL responses are CDN-cacheable. GraphQL is allowed only through persisted queries.';

async function grilled() {
  const ws = fakeWorkspace(kestrel, { 'Kuldeep Takhi': KULDEEP });
  const source = await adr007(ws);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [conflict(source.sourceId)] }))).ok);
  return { ws, source, id: `decision:${source.sourceId}` };
}

const errorsOf = (res: { ok: boolean; errors?: string[] }) => (assert.ok(!res.ok), res.errors!.join('; '));

test('override without a reason is rejected and changes nothing', async () => {
  const { ws, id } = await grilled();
  for (const reason of [undefined, '', '   ']) assert.match(errorsOf(await resolveConflict(ws, EPIC, id, 'override', ISHAN, reason)), /needs a reason/);
  assert.equal((await ws.getVerdict(EPIC))!.conflicts[0].status, 'open');
  assert.deepEqual([await ws.records(), ws.comments], [[], []]);
});

test('a conflict the viewer cannot open cannot be resolved', async () => {
  const { ws, id } = await grilled();
  const outsider = { ...ws, canView: async () => false };
  for (const how of ['accept', 'override']) assert.match(errorsOf(await resolveConflict(outsider, EPIC, id, how, ISHAN, REASON)), /can't open what this conflict cites/);
  assert.equal((await ws.getVerdict(EPIC))!.conflicts[0].status, 'open');
});

test('unknown, bad and already-resolved resolutions are rejected', async () => {
  const { ws, id } = await grilled();
  assert.match(errorsOf(await resolveConflict(ws, EPIC, 'decision:999', 'accept', ISHAN)), /no conflict/);
  assert.match(errorsOf(await resolveConflict(ws, EPIC, id, 'maybe', ISHAN)), /must be "accept", "update", "override", "confirm", "dismiss" or "involve"/);
  assert.ok((await resolveConflict(ws, EPIC, id, 'accept', ISHAN)).ok);
  assert.match(errorsOf(await resolveConflict(ws, EPIC, id, 'override', ISHAN, REASON)), /already accepted/);
});

test('accept sets the status only: no record, no log, no mention', async () => {
  const { ws, id } = await grilled();
  const res = await resolveConflict(ws, EPIC, id, 'accept', ISHAN, undefined, new Date('2026-11-10T12:00:00Z'));
  assert.ok(res.ok);
  const [c] = res.verdict.conflicts;
  assert.deepEqual([c.status, c.resolution], ['accepted', { how: 'accepted', by: ISHAN, at: '2026-11-10T12:00:00.000Z' }]);
  assert.deepEqual(await ws.getVerdict(EPIC), res.verdict);
  assert.deepEqual([await ws.records(), ws.comments, ws.logs.size], [[], [], 0]);
});

test('override supersedes ADR-007, creates the record, renders the log and mentions Kuldeep', async () => {
  const { ws, source, id } = await grilled();
  const res = await resolveConflict(ws, EPIC, id, 'override', ISHAN, `  ${REASON} `, new Date('2026-11-10T12:00:00Z'));
  assert.ok(res.ok);
  const r = res.record!;
  assert.deepEqual(
    [r.id, r.space, r.rationale, r.owner, r.decidedAt, r.source, r.tier, r.status, r.supersedes, r.link],
    ['DR-1', 'KDEC', REASON, ISHAN, '2026-11-10', `grill of ${EPIC}`, 'trusted', 'active', { id: source.sourceId, title: source.title, link: source.link }, 'https://kestrel.example/wiki/KDEC/decision-log'],
  );
  assert.deepEqual(await ws.records(), [r]);
  assert.deepEqual(ws.logs.get('KDEC'), [r]);
  const [c] = res.verdict.conflicts;
  assert.deepEqual([c.status, c.resolution?.reason, c.resolution?.record], ['overridden', REASON, 'DR-1']);
  assert.equal(ws.comments.length, 1);
  assert.deepEqual([ws.comments[0].epicKey, ws.comments[0].mention], [EPIC, { accountId: KULDEEP, name: 'Kuldeep Takhi' }]);
  // Everyone who can see the epic reads the comment: it carries the reason and the new record, never the old decision's title.
  const { text } = ws.comments[0];
  assert.ok(text.includes(REASON) && text.includes('DR-1') && !text.includes(source.title) && !text.includes('ADR-007'));
});

test('an override whose verdict save failed can be retried: same record, one comment; other epics are still refused', async () => {
  const { ws, source, id } = await grilled();
  assert.ok((await saveVerdict(ws, 'KMOB-2', JSON.stringify({ overall: 'conflicts', conflicts: [conflict(source.sourceId)] }))).ok);
  let down = true;
  const flaky = {
    ...ws,
    putVerdict: async (v: Parameters<typeof ws.putVerdict>[0]) => {
      if (down) throw new Error('storage down');
      return ws.putVerdict(v);
    },
  };
  await assert.rejects(resolveConflict(flaky, EPIC, id, 'override', ISHAN, REASON), /storage down/);
  assert.deepEqual([(await ws.records()).map((r) => r.id), (await ws.getVerdict(EPIC))!.conflicts[0].status, ws.comments.length], [['DR-1'], 'open', 0]);
  down = false;
  const res = await resolveConflict(flaky, EPIC, id, 'override', ISHAN, REASON);
  assert.ok(res.ok);
  const [c] = res.verdict.conflicts;
  assert.deepEqual([(await ws.records()).map((r) => r.id), res.record?.id, c.status, c.resolution?.record, c.resolution?.reason, ws.comments.length], [['DR-1'], 'DR-1', 'overridden', 'DR-1', REASON, 1]);
  assert.match(errorsOf(await resolveConflict(ws, 'KMOB-2', id, 'override', ISHAN, REASON)), /already superseded by DR-1/);
});

test('a failed owner lookup after an override is a warning, not a failure', async () => {
  const { ws, id } = await grilled();
  const noSearch = {
    ...ws,
    findAccount: async () => {
      throw new Error('user search down');
    },
  };
  const res = await resolveConflict(noSearch, EPIC, id, 'override', ISHAN, REASON);
  assert.ok(res.ok);
  assert.match(res.warning!, /override is saved, but the comment mentioning Kuldeep Takhi failed: Error: user search down/);
  assert.deepEqual([(await ws.getVerdict(EPIC))!.conflicts[0].status, (await ws.records()).length], ['overridden', 1]);
});

test('only the invented Kestrel people may fall back to whoever loaded the demo', () => {
  assert.deepEqual([...demoPeople].sort(), ['Amara Nwosu', 'Dana Okafor', 'Kuldeep Takhi', 'Leo Marchetti', 'Tomasz Wierzbicki']);
});

test('later grills exclude superseded ADR-007 and cite the new record', async () => {
  const { ws, source, id } = await grilled();
  assert.ok((await resolveConflict(ws, EPIC, id, 'override', ISHAN, REASON)).ok);
  const res = await gatherDecisionEvidence(ws, 'KMOB-2');
  assert.ok(res.ok);
  assert.equal(res.epic.summary, 'Expose a GraphQL endpoint for partner integrations');
  assert.deepEqual(res.scanned, { decisionPages: 7, decisionRecords: 1, suspectedPages: 0 });
  assert.ok(!res.trusted.some((e) => e.sourceId === source.sourceId));
  assert.match(res.trusted.find((e) => e.sourceId === 'DR-1')!.text, /GraphQL is allowed only through persisted queries/);
  // A verdict citing the record is accepted and readable; one citing ADR-007 no longer is.
  const cite = (sourceId: string, excerpt: string) =>
    JSON.stringify({ overall: 'conflicts', conflicts: [{ ...conflict(sourceId), owner: 'Ishan', evidence: [{ sourceId, excerpt }] }] });
  const ok = await saveVerdict(ws, 'KMOB-2', cite('DR-1', 'GraphQL is allowed only through persisted queries.'));
  assert.ok(ok.ok);
  const [e] = ok.verdict.conflicts[0].evidence;
  assert.deepEqual([e.sourceType, e.link], ['record', 'https://kestrel.example/wiki/KDEC/decision-log']);
  assert.equal((await readVerdict(ws, 'KMOB-2'))!.conflicts[0].restricted, undefined);
  assert.match(errorsOf(await saveVerdict(ws, 'KMOB-2', cite(source.sourceId, 'We will not introduce a GraphQL gateway for mobile.'))), /not a scanned source/);
});

test("a viewer who can't open the Decision Log gets no record as evidence", async () => {
  const { ws, id } = await grilled();
  assert.ok((await resolveConflict(ws, EPIC, id, 'override', ISHAN, REASON)).ok);
  const outsider = { ...ws, canView: async (sourceId: string) => !sourceId.startsWith('DR-') };
  const res = await gatherDecisionEvidence(outsider, 'KMOB-2');
  assert.ok(res.ok);
  assert.deepEqual([res.trusted.some((e) => e.sourceId === 'DR-1'), res.scanned.decisionRecords], [false, 0]);
});

test('overriding a record supersedes it and mentions its owner by account id', async () => {
  const { ws, id } = await grilled();
  assert.ok((await resolveConflict(ws, EPIC, id, 'override', ISHAN, REASON)).ok);
  const c = { ...conflict('DR-1'), owner: 'Ishan', evidence: [{ sourceId: 'DR-1', excerpt: 'GraphQL is allowed only through persisted queries.' }] };
  assert.ok((await saveVerdict(ws, 'KMOB-2', JSON.stringify({ overall: 'conflicts', conflicts: [c] }))).ok);
  const dana = { accountId: 'acc-dana', name: 'Dana Okafor' };
  assert.ok((await resolveConflict(ws, 'KMOB-2', 'decision:DR-1', 'override', dana, 'Partners get a signed allow-list of queries instead.')).ok);
  const [dr1, dr2] = await ws.records();
  assert.deepEqual([dr1.status, dr1.supersededBy, dr2.id, dr2.supersedes?.id], ['superseded', 'DR-2', 'DR-2', 'DR-1']);
  assert.deepEqual(ws.comments[1].mention, { accountId: ISHAN.accountId, name: 'Ishan' });
  const later = await gatherDecisionEvidence(ws, EPIC);
  assert.ok(later.ok);
  assert.deepEqual(later.trusted.filter((e) => e.sourceId.startsWith('DR-')).map((e) => e.sourceId), ['DR-2']);
});

test('an owner with no account on the site is still named, as plain text', async () => {
  const ws = fakeWorkspace(kestrel);
  const source = await adr007(ws);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [conflict(source.sourceId)] }))).ok);
  assert.ok((await resolveConflict(ws, EPIC, `decision:${source.sourceId}`, 'override', ISHAN, REASON)).ok);
  assert.deepEqual(ws.comments[0].mention, { accountId: null, name: 'Kuldeep Takhi' });
});

test('update sets the status only: no record, no log, no mention', async () => {
  const { ws, id } = await grilled();
  const res = await resolveConflict(ws, EPIC, id, 'update', ISHAN, undefined, new Date('2026-11-11T12:00:00Z'));
  assert.ok(res.ok);
  const [c] = res.verdict.conflicts;
  assert.deepEqual([c.status, c.resolution, res.verdict.overall], ['updated', { how: 'updated', by: ISHAN, at: '2026-11-11T12:00:00.000Z' }, 'conflicts']);
  assert.deepEqual([await ws.records(), ws.comments, ws.logs.size], [[], [], 0]);
  // Update is a promise, not a fix: the gate holds until a re-grill confirms it.
  ws.gates.add('KMOB');
  assert.match(await blocked(ws), /1 conflict is marked Update on KMOB-1\. Edit the epic, then re-grill it/);
});

test('editing the summary or description stales the verdict; other changes do not', async () => {
  const { ws, id } = await grilled();
  const epic = ws.epics.find((e) => e.key === EPIC)!;
  Object.assign(epic, { labels: ['kestrel-demo', 'q4'], assignee: 'acc-dana', watchers: [KULDEEP], status: 'In Progress' });
  assert.equal((await readVerdict(ws, EPIC))!.stale, false);
  epic.description += ' Load-test the cache layer first.';
  assert.equal((await readVerdict(ws, EPIC))!.stale, true);
  assert.match(errorsOf(await resolveConflict(ws, EPIC, id, 'accept', ISHAN)), /changed since it was grilled/);
  epic.description = kestrel.issues[0].description;
  epic.summary += '!';
  assert.equal((await readVerdict(ws, EPIC))!.stale, true);
});

const blocked = async (ws: Parameters<typeof gateCheck>[0]) => {
  const g = await gateCheck(ws, EPIC);
  assert.ok(!g.pass);
  return g.message;
};

test('gate: off lets everything through; on blocks missing, stale and open, and passes when clear', async () => {
  const ws = fakeWorkspace(kestrel);
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
  ws.gates.add('KMOB');
  assert.match(await blocked(ws), /KMOB-1 has not been grilled yet\. Open the Precedent panel on KMOB-1/);
  const source = await adr007(ws);
  const verdict = JSON.stringify({ overall: 'conflicts', conflicts: [conflict(source.sourceId)] });
  assert.ok((await saveVerdict(ws, EPIC, verdict)).ok);
  const open = await blocked(ws);
  assert.match(open, /KMOB-1 has 1 open conflict to resolve/);
  // Counts only: the gate never repeats what a decision says.
  assert.ok(!/ADR|GraphQL|REST/.test(open));
  ws.epics[0].description += ' Load-test the cache layer first.';
  assert.match(await blocked(ws), /KMOB-1 changed since it was grilled\. Re-grill it/);
  assert.ok((await saveVerdict(ws, EPIC, verdict)).ok);
  assert.ok((await resolveConflict(ws, EPIC, `decision:${source.sourceId}`, 'accept', ISHAN)).ok);
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
  ws.epics[0].description += ' Another edit.';
  ws.gates.delete('KMOB');
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
});

test("gate counts open conflicts the viewer can't open, and lets non-epics through", async () => {
  const { ws } = await grilled();
  ws.gates.add('KMOB');
  assert.match(await blocked({ ...ws, canView: async () => false }), /1 open conflict/);
  ws.epics[0].type = 'Story';
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
});

test('re-grill carries resolutions over: kept, reopened, fixed and new', async () => {
  const extra = [
    { title: 'ADR-101: Cache layer', labels: ['decision'], body: ['We load-test the cache layer before any gateway change.'] },
    { title: 'ADR-102: Payload size', labels: ['decision'], body: ['Mobile payloads stay under 50 KB.'] },
    { title: 'ADR-103: Flags', labels: ['decision'], body: ['Every gateway change ships behind a feature flag.'] },
    { title: 'ADR-104: Owners', labels: ['decision'], body: ['New endpoints need a named owner.'] },
    { title: 'ADR-105: Versioning', labels: ['decision'], body: ['Public APIs are versioned in the URL.'] },
  ];
  const ws = fakeWorkspace({ pages: [...kestrel.pages, ...extra], issues: kestrel.issues }, { 'Kuldeep Takhi': KULDEEP });
  const gathered = await gatherDecisionEvidence(ws, EPIC);
  assert.ok(gathered.ok);
  const sourceOf = (prefix: string) => gathered.trusted.find((e) => e.title.startsWith(prefix))!.sourceId;
  const id = (prefix: string) => `decision:${sourceOf(prefix)}`;
  const cite = (prefix: string) => {
    const sourceId = sourceOf(prefix);
    const excerpt = extra.find((p) => p.title.startsWith(prefix))?.body[0] ?? 'We will not introduce a GraphQL gateway for mobile.';
    return { ...conflict(sourceId), evidence: [{ sourceId, excerpt }] };
  };
  const grill = (...prefixes: string[]) => saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: prefixes.map(cite) }));

  assert.ok((await grill('ADR-007', 'ADR-101', 'ADR-102', 'ADR-103', 'ADR-105')).ok);
  for (const [prefix, how] of [['ADR-007', 'override'], ['ADR-101', 'update'], ['ADR-102', 'accept'], ['ADR-103', 'update']])
    assert.ok((await resolveConflict(ws, EPIC, id(prefix), how, ISHAN, REASON)).ok, `${how} ${prefix}`);
  // An override whose decision is still scanned, so it matches on re-grill (a real override supersedes it).
  const v = (await ws.getVerdict(EPIC))!;
  const r105 = { how: 'overridden' as const, by: ISHAN, at: '2026-11-11T00:00:00.000Z', reason: 'URL versions confuse partners.', record: 'DR-9' };
  await ws.putVerdict({ ...v, conflicts: v.conflicts.map((c) => (c.id === id('ADR-105') ? { ...c, status: 'overridden', resolution: r105 } : c)) });

  ws.epics[0].description += ' We load-test the cache layer first.';
  assert.equal((await readVerdict(ws, EPIC))!.stale, true);
  // ADR-101 (fake evidence standing in for INC-42) no longer applies, ADR-007 is superseded, ADR-104 is new.
  const res = await grill('ADR-102', 'ADR-103', 'ADR-104', 'ADR-105');
  assert.ok(res.ok);
  const status = Object.fromEntries(res.verdict.conflicts.map((c) => [c.evidence[0].title.slice(0, 7), [c.status, c.resolution?.how]]));
  assert.deepEqual(status, {
    'ADR-102': ['accepted', 'accepted'],
    'ADR-103': ['open', undefined],
    'ADR-104': ['open', undefined],
    'ADR-105': ['overridden', 'overridden'],
    'ADR-101': ['fixed', 'updated'],
    'ADR-007': ['overridden', 'overridden'],
  });
  assert.deepEqual(res.verdict.conflicts.find((c) => c.id === id('ADR-105'))!.resolution, r105);
  assert.deepEqual([res.verdict.overall, (await readVerdict(ws, EPIC))!.stale], ['conflicts', false]);
  ws.gates.add('KMOB');
  assert.match(await blocked(ws), /2 open conflicts/);
  for (const prefix of ['ADR-103', 'ADR-104']) assert.ok((await resolveConflict(ws, EPIC, id(prefix), 'accept', ISHAN)).ok);
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
  assert.equal((await ws.getVerdict(EPIC))!.overall, 'ready');
});

// Duplicate lens. KAPI-1 is "API-88" in the PRD: the in-progress mobile payload epic.
const OVERLAP = 'Trim BFF response payloads for the top 10 mobile screens';
const duplicate = (sourceId = 'KAPI-1', excerpt = OVERLAP) => ({
  lens: 'duplicate',
  claim: 'KAPI-1 already trims mobile payloads and lengthens CDN caching, which this epic also covers. It stays on REST + BFF and leaves checkout alone.',
  evidence: [{ sourceId, excerpt }],
});

test('Duplicate lens on MOB-31 returns API-88 as an open candidate', async () => {
  const res = await gatherDuplicateEvidence(fakeWorkspace(kestrel), EPIC);
  assert.ok(res.ok);
  const hit = res.candidates.find((c) => c.issueKey === 'KAPI-1')!;
  assert.deepEqual([hit.summary, hit.status, hit.project, hit.link], ['Mobile payload optimisation', 'In Progress', 'KAPI', 'https://kestrel.example/browse/KAPI-1']);
  assert.match(hit.description, /CDN TTLs/);
  assert.equal(res.scanned.openIssues, res.candidates.length);
  assert.ok(res.searchedFor.includes('mobile') && !res.searchedFor.includes('with'));
});

test('Duplicate lens excludes the epic itself, its children and Done issues', async () => {
  const ws = fakeWorkspace({
    pages: kestrel.pages,
    issues: [
      ...kestrel.issues,
      { project: 'KMOB', type: 'Story', summary: 'Mobile GraphQL schema', description: 'Schema for the gateway.', status: 'In Progress', parent: 'KMOB-1' },
      { project: 'KAPI', type: 'Epic', summary: 'Mobile REST v0 cleanup', description: 'Old mobile endpoints.', status: 'Done' },
    ],
  });
  const res = await gatherDuplicateEvidence(ws, EPIC);
  assert.ok(res.ok);
  assert.deepEqual(res.candidates.map((c) => c.issueKey).sort(), ['KAPI-1', 'KMOB-2']);
  assert.match(errorsOf(await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [duplicate('KMOB-3', 'Schema for the gateway.')] }))), /"KMOB-3" is not an issue the duplicate lens returned/);
});

test('save-verdict accepts a duplicate conflict and rejects bad ones', async () => {
  const ws = fakeWorkspace(kestrel);
  const res = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [{ ...duplicate(), link: 'https://evil.example' }] }));
  assert.ok(res.ok);
  const [c] = res.verdict.conflicts;
  assert.deepEqual([c.id, c.lens, c.tier, c.status, c.claim], ['duplicate:KAPI-1', 'duplicate', undefined, 'open', duplicate().claim]);
  assert.deepEqual(c.evidence, [
    { sourceType: 'issue', sourceId: 'KAPI-1', title: 'KAPI-1: Mobile payload optimisation', link: 'https://kestrel.example/browse/KAPI-1', detail: 'In Progress · KAPI', excerpt: OVERLAP },
  ]);
  assert.equal(res.verdict.scanned.openIssues, 2);
  const one = (...conflicts: object[]) => saveVerdict(fakeWorkspace(kestrel), EPIC, JSON.stringify({ overall: 'conflicts', conflicts }));
  assert.match(errorsOf(await one(duplicate('KAPI-9'))), /"KAPI-9" is not an issue the duplicate lens returned for KMOB-1/);
  assert.match(errorsOf(await one(duplicate(EPIC, 'Mobile screens over-fetch'))), /"KMOB-1" is not an issue/);
  assert.match(errorsOf(await one(duplicate('KAPI-1', 'KAPI-1 rewrites the whole mobile stack in GraphQL.'))), /not a word-for-word quote from "KAPI-1"/);
  assert.match(errorsOf(await one(duplicate(), duplicate('KAPI-1', 'longer CDN TTLs on read endpoints'))), /two conflicts cite duplicate:KAPI-1/);
  assert.match(errorsOf(await one({ ...duplicate(), evidence: [] })), /exactly 1 item/);
});

test('decision and duplicate conflicts both carry over on re-grill, and the gate counts both', async () => {
  const ws = fakeWorkspace(kestrel);
  const both = JSON.stringify({ overall: 'conflicts', conflicts: [conflict((await adr007(ws)).sourceId), duplicate()] });
  assert.ok((await saveVerdict(ws, EPIC, both)).ok);
  ws.gates.add('KMOB');
  const open = await blocked(ws);
  assert.match(open, /2 open conflicts/);
  assert.ok(!/KAPI|payload/.test(open));
  assert.ok((await resolveConflict(ws, EPIC, 'duplicate:KAPI-1', 'accept', ISHAN)).ok);
  assert.match(await blocked(ws), /1 open conflict/);
  ws.epics[0].description += ' Load-test the cache layer first.';
  const res = await saveVerdict(ws, EPIC, both);
  assert.ok(res.ok);
  assert.deepEqual(res.verdict.conflicts.map((c) => [c.id.split(':')[0], c.status]), [['decision', 'open'], ['duplicate', 'accepted']]);
  assert.equal(res.verdict.overall, 'conflicts');
});

test('coordinate (accept) on a duplicate sets the status only; proceed (override) keeps the reason, writes no record', async () => {
  const ws = fakeWorkspace(kestrel, { 'Kuldeep Takhi': KULDEEP });
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [duplicate(), duplicate('KMOB-2', 'Expose a public GraphQL endpoint')] }))).ok);
  const res = await resolveConflict(ws, EPIC, 'duplicate:KAPI-1', 'accept', ISHAN, undefined, new Date('2026-11-11T12:00:00Z'));
  assert.ok(res.ok);
  assert.deepEqual([res.verdict.conflicts[0].status, res.verdict.conflicts[0].resolution], ['accepted', { how: 'accepted', by: ISHAN, at: '2026-11-11T12:00:00.000Z' }]);
  assert.match(errorsOf(await resolveConflict(ws, EPIC, 'duplicate:KMOB-2', 'override', ISHAN)), /needs a reason/);
  const go = await resolveConflict(ws, EPIC, 'duplicate:KMOB-2', 'override', ISHAN, 'Partner API is a separate surface.');
  assert.ok(go.ok);
  assert.deepEqual([go.verdict.conflicts[1].status, go.verdict.conflicts[1].resolution?.reason, go.record, go.verdict.overall], ['overridden', 'Partner API is a separate surface.', undefined, 'ready']);
  assert.deepEqual([await ws.records(), ws.comments, ws.logs.size], [[], [], 0]);
});

test("a viewer who can't open the overlapping issue sees the conflict, not its contents, and can't resolve it", async () => {
  const ws = fakeWorkspace(kestrel);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [duplicate()] }))).ok);
  const outsider = { ...ws, canViewIssue: async () => false };
  const [hidden] = (await readVerdict(outsider, EPIC))!.conflicts;
  assert.deepEqual([hidden.restricted, hidden.lens, hidden.claim, hidden.evidence], [true, 'duplicate', '', []]);
  assert.match(errorsOf(await resolveConflict(outsider, EPIC, 'duplicate:KAPI-1', 'accept', ISHAN)), /can't open what this conflict cites/);
});

test('a hidden conflict reaches the viewer with no id, resolution or reason', async () => {
  const ws = fakeWorkspace(kestrel);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [duplicate()] }))).ok);
  assert.ok((await resolveConflict(ws, EPIC, 'duplicate:KAPI-1', 'override', ISHAN, 'KAPI-1 only trims payloads.')).ok);
  const [hidden] = (await readVerdict({ ...ws, canViewIssue: async () => false }, EPIC))!.conflicts;
  assert.deepEqual(hidden, { id: 'restricted:0', lens: 'duplicate', claim: '', rationale: '', decidedAt: '', owner: '', evidence: [], status: 'overridden', restricted: true });
});

test("a re-grill by someone who can't open a conflict's source leaves it unsettled; one who can clears it", async () => {
  const ws = fakeWorkspace(kestrel);
  const source = await adr007(ws);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [conflict(source.sourceId), duplicate()] }))).ok);
  assert.ok((await resolveConflict(ws, EPIC, 'duplicate:KAPI-1', 'update', ISHAN)).ok);
  ws.gates.add('KMOB');
  const clear = JSON.stringify({ overall: 'ready', conflicts: [] });
  const statuses = (v: { conflicts: { id: string; status: string }[] }) => v.conflicts.map((c) => [c.id, c.status]);
  // Their grill never saw ADR-007 or KAPI-1 (their searches don't return them), so "nothing found" proves nothing about either.
  const outsider = { ...ws, decisionPages: async () => [], openIssues: async () => [], canView: async () => false, canViewIssue: async () => false };
  const blind = await saveVerdict(outsider, EPIC, clear);
  assert.ok(blind.ok);
  // The Update on KAPI-1 can't be confirmed, so it reopens for someone who can open KAPI-1 to decide again.
  assert.deepEqual(statuses(blind.verdict), [[`decision:${source.sourceId}`, 'open'], ['duplicate:KAPI-1', 'open']]);
  assert.equal(blind.verdict.conflicts[1].resolution, undefined);
  assert.equal(blind.verdict.overall, 'conflicts');
  assert.match(await blocked(ws), /2 open conflicts/);
  assert.ok((await resolveConflict(ws, EPIC, 'duplicate:KAPI-1', 'update', ISHAN)).ok);
  const seen = await saveVerdict(ws, EPIC, clear);
  assert.ok(seen.ok);
  assert.deepEqual(statuses(seen.verdict), [['duplicate:KAPI-1', 'fixed']]);
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
});

test('a resolution saved while an override is being written is kept', async () => {
  const ws = fakeWorkspace(kestrel, { 'Kuldeep Takhi': KULDEEP });
  const source = await adr007(ws);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [conflict(source.sourceId), duplicate()] }))).ok);
  // Someone coordinates with KAPI-1 while the override's Decision Log write is in flight.
  let coordinate: ReturnType<typeof resolveConflict> | undefined;
  const slow = {
    ...ws,
    writeDecisionLog: async (...args: Parameters<typeof ws.writeDecisionLog>) => {
      coordinate = resolveConflict(ws, EPIC, 'duplicate:KAPI-1', 'accept', ISHAN);
      await new Promise((r) => setTimeout(r, 5));
      return ws.writeDecisionLog(...args);
    },
  };
  assert.ok((await resolveConflict(slow, EPIC, `decision:${source.sourceId}`, 'override', ISHAN, REASON)).ok);
  assert.ok((await coordinate!).ok);
  const stored = (await ws.getVerdict(EPIC))!;
  assert.deepEqual([stored.conflicts.map((c) => c.status), stored.overall], [['overridden', 'accepted'], 'ready']);
});

test('two conflicts resolved at the same moment both stay resolved', async () => {
  const ws = fakeWorkspace(kestrel);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [duplicate(), duplicate('KMOB-2', 'Expose a public GraphQL endpoint')] }))).ok);
  // Slow storage: both requests read the verdict before either has written it back.
  const slow = { ...ws, putVerdict: async (v: Parameters<typeof ws.putVerdict>[0]) => (await new Promise((r) => setTimeout(r, 5)), ws.putVerdict(v)) };
  const [a, b] = await Promise.all([resolveConflict(slow, EPIC, 'duplicate:KAPI-1', 'accept', ISHAN), resolveConflict(slow, EPIC, 'duplicate:KMOB-2', 'accept', ISHAN)]);
  assert.ok(a.ok && b.ok);
  assert.deepEqual((await ws.getVerdict(EPIC))!.conflicts.map((c) => c.status), ['accepted', 'accepted']);
});

test('a conflict on an overlapping issue past the search limit stays; one on a deleted issue clears on re-grill', async () => {
  const ws = fakeWorkspace(kestrel);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [duplicate()] }))).ok);
  ws.gates.add('KMOB');
  const clear = JSON.stringify({ overall: 'ready', conflicts: [] });
  // KAPI-1 still exists and this person can open it, but the search no longer returned it.
  const missed = await saveVerdict({ ...ws, openIssues: async () => [] }, EPIC, clear);
  assert.ok(missed.ok);
  assert.deepEqual(missed.verdict.conflicts.map((c) => [c.id, c.status]), [['duplicate:KAPI-1', 'open']]);
  // Deleted: nobody can open or resolve it now, so a re-grill clears it and the gate lets the epic through.
  ws.deleteIssue('KAPI-1');
  const after = await saveVerdict(ws, EPIC, clear);
  assert.ok(after.ok);
  assert.deepEqual([after.verdict.conflicts, after.verdict.overall], [[], 'ready']);
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
});

test('an Update on overlapping work that is now Done becomes fixed on re-grill', async () => {
  const ws = fakeWorkspace(kestrel);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [duplicate()] }))).ok);
  assert.ok((await resolveConflict(ws, EPIC, 'duplicate:KAPI-1', 'update', ISHAN)).ok);
  ws.gates.add('KMOB');
  ws.epics.find((e) => e.key === 'KAPI-1')!.status = 'Done';
  const res = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'ready', conflicts: [] }));
  assert.ok(res.ok);
  assert.deepEqual(res.verdict.conflicts.map((c) => [c.id, c.status]), [['duplicate:KAPI-1', 'fixed']]);
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
});

// Suspected tier. The sync notes are deliberately unlabelled: a decision buried in meeting notes.
const SYNC = 'Platform sync notes: 2 Feb 2026';
const FREEZE = 'Decided: the mobile checkout path is frozen until the v1 API retires at the end of Q3 2026.';
const suspect = (sourceId: string, excerpt = FREEZE) => ({
  lens: 'decision',
  tier: 'suspected',
  claim: 'The epic puts a gateway in front of the mobile checkout flow, which the team froze until v1 retires.',
  // The page names attendees but no owner and gives no reason: the agent must not guess them.
  rationale: 'Not stated on the page',
  decidedAt: '2 Feb 2026',
  owner: 'Not stated on the page',
  evidence: [{ sourceId, excerpt }],
});

async function syncNotes(ws: ReturnType<typeof fakeWorkspace>, epicKey = EPIC) {
  const res = await gatherDecisionEvidence(ws, epicKey);
  assert.ok(res.ok);
  return res.suspected.find((e) => e.title === SYNC);
}

test('Suspected tier on MOB-31: the unlabelled sync notes are suspected, never trusted; labelled ADRs never suspected', async () => {
  const res = await gatherDecisionEvidence(fakeWorkspace(kestrel), EPIC);
  assert.ok(res.ok);
  const hit = res.suspected.find((e) => e.title === SYNC)!;
  assert.match(hit.text, /mobile checkout path is frozen/);
  assert.match(hit.link, /^https:/);
  assert.ok(!res.trusted.some((e) => e.title === SYNC));
  assert.ok(!res.suspected.some((e) => e.title.startsWith('ADR-')));
  assert.ok(!res.suspected.some((e) => res.trusted.some((t) => t.sourceId === e.sourceId)));
  assert.equal(res.scanned.suspectedPages, res.suspected.length);
});

test('postmortem pages never appear in the suspected tier', async () => {
  // INC-42 matches KMOB-1's words (#8's hand check showed it as a "possible earlier decision").
  for (const key of [EPIC, 'KMOB-2', 'KAPI-1']) {
    const res = await gatherDecisionEvidence(fakeWorkspace(kestrel), key);
    assert.ok(res.ok);
    assert.ok(![...res.suspected, ...res.trusted].some((e) => e.title.startsWith('INC-42')), key);
  }
  // Unlabelled, the same page would be a suspect: the label is what keeps it out.
  const pages = kestrel.pages.map((p) => (p.title.startsWith('INC-42') ? { ...p, labels: [] } : p));
  const res = await gatherDecisionEvidence(fakeWorkspace({ ...kestrel, pages }), EPIC);
  assert.ok(res.ok && res.suspected.some((e) => e.title.startsWith('INC-42')));
});

test('save-verdict accepts a suspected conflict and rejects one on a trusted page, an unreturned page or a bad quote', async () => {
  const ws = fakeWorkspace(kestrel);
  const sync = (await syncNotes(ws))!;
  const adr = await adr007(ws);
  const save = (...conflicts: object[]) => saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts }));
  assert.match(errorsOf(await save(suspect(adr.sourceId, 'We will not introduce a GraphQL gateway for mobile.'))), /is not a page in "suspected" for KMOB-1/);
  assert.match(errorsOf(await save(suspect(sync.sourceId, 'GraphQL is banned for mobile.'))), /not a word-for-word quote from "Platform sync notes/);
  assert.match(errorsOf(await save({ ...suspect(sync.sourceId), evidence: [{ sourceId: sync.sourceId, excerpt: FREEZE }, { sourceId: sync.sourceId, excerpt: FREEZE }] })), /exactly 1 item: the suspected page/);
  // A trusted conflict can't cite a suspected page.
  assert.match(errorsOf(await save({ ...conflict(sync.sourceId), evidence: [{ sourceId: sync.sourceId, excerpt: FREEZE }] })), /is not a scanned source/);
  // KMOB-2's search does not return the sync notes, so its verdict can't cite them.
  assert.equal(await syncNotes(ws, 'KMOB-2'), undefined);
  assert.match(errorsOf(await saveVerdict(ws, 'KMOB-2', JSON.stringify({ overall: 'conflicts', conflicts: [suspect(sync.sourceId)] }))), /is not a page in "suspected" for KMOB-2/);
  assert.equal(await ws.getVerdict(EPIC), null);
  const res = await save(conflict(adr.sourceId), { ...suspect(sync.sourceId), link: 'https://evil.example' }, duplicate());
  assert.ok(res.ok);
  const c = res.verdict.conflicts[1];
  assert.deepEqual([c.id, c.tier, c.status, c.evidence[0].title, c.evidence[0].link], [`decision:${sync.sourceId}`, 'suspected', 'open', SYNC, sync.link]);
  assert.equal(res.verdict.scanned.suspectedPages, 1);
  // An unconfirmed suspicion is weak evidence: the gate counts only the trusted and duplicate ones.
  ws.gates.add('KMOB');
  assert.match(await blocked(ws), /2 open conflicts/);
  for (const other of [`decision:${adr.sourceId}`, 'duplicate:KAPI-1']) assert.ok((await resolveConflict(ws, EPIC, other, 'accept', ISHAN)).ok);
  assert.deepEqual([(await ws.getVerdict(EPIC))!.conflicts[1].status, await gateCheck(ws, EPIC)], ['open', { pass: true }]);
});

async function suspectedGrill() {
  const ws = fakeWorkspace(kestrel, { 'Kuldeep Takhi': KULDEEP });
  const sync = (await syncNotes(ws))!;
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [suspect(sync.sourceId), duplicate()] }))).ok);
  return { ws, sync, id: `decision:${sync.sourceId}` };
}

test('confirm promotes the page to a trusted record owned by the confirmer; the conflict stays open and an override then supersedes it', async () => {
  const { ws, sync, id } = await suspectedGrill();
  const res = await resolveConflict(ws, EPIC, id, 'confirm', ISHAN);
  assert.ok(res.ok);
  const r = res.record!;
  // The owner comes from Jira (the person confirming), never from the agent's reading of the page.
  assert.deepEqual(
    [r.id, r.space, r.title, r.statement, r.owner, r.rationale, r.decidedAt, r.source, r.tier, r.status, r.fromPage, r.link],
    ['DR-1', 'KDEC', `DR-1: ${SYNC}`, FREEZE, ISHAN, 'Not stated on the page', '2 Feb 2026', sync.link, 'trusted', 'active', sync.sourceId, 'https://kestrel.example/wiki/KDEC/decision-log'],
  );
  assert.deepEqual([await ws.records(), ws.logs.get('KDEC')], [[r], [r]]);
  const c = res.verdict.conflicts.find((x) => x.id === res.conflictId)!;
  assert.deepEqual([res.conflictId, c.status, c.tier, c.evidence.map((e) => [e.sourceType, e.sourceId, e.link])], ['decision:DR-1', 'open', 'trusted', [['record', 'DR-1', r.link]]]);
  assert.equal(c.owner, ISHAN.name);
  assert.ok(!res.verdict.conflicts.some((x) => x.id === id));
  assert.deepEqual(ws.comments, []);
  // Confirmed, it is a trusted conflict and holds the epic at the gate with the overlap.
  ws.gates.add('KMOB');
  assert.match(await blocked(ws), /2 open conflicts/);
  // Next grill: the page is no longer suspected; its record is trusted, and citing it keeps the same conflict.
  const later = await gatherDecisionEvidence(ws, EPIC);
  assert.ok(later.ok);
  assert.deepEqual([later.suspected.some((e) => e.sourceId === sync.sourceId), later.trusted.some((e) => e.sourceId === 'DR-1')], [false, true]);
  assert.match(errorsOf(await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [suspect(sync.sourceId)] }))), /not a page in "suspected"/);
  const cited = { ...conflict('DR-1'), owner: 'Ishan', evidence: [{ sourceId: 'DR-1', excerpt: FREEZE }] };
  const regrill = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [cited, duplicate()] }));
  assert.ok(regrill.ok);
  assert.deepEqual(regrill.verdict.conflicts.map((x) => [x.id, x.status]), [['decision:DR-1', 'open'], ['duplicate:KAPI-1', 'open']]);
  // Confirm and dismiss only apply to suspected conflicts; the confirmed one now takes Accept / Update / Override.
  for (const how of ['confirm', 'dismiss']) {
    assert.match(errorsOf(await resolveConflict(ws, EPIC, 'decision:DR-1', how, ISHAN)), /only a possible earlier decision can be confirmed or dismissed; decision:DR-1 is a trusted decision/);
    assert.match(errorsOf(await resolveConflict(ws, EPIC, 'duplicate:KAPI-1', how, ISHAN)), /duplicate:KAPI-1 is overlapping work/);
  }
  const dana = { accountId: 'acc-dana', name: 'Dana Okafor' };
  assert.ok((await resolveConflict(ws, EPIC, 'decision:DR-1', 'override', dana, REASON)).ok);
  const [dr1, dr2] = await ws.records();
  assert.deepEqual([dr1.status, dr1.supersededBy, dr2.supersedes?.id], ['superseded', 'DR-2', 'DR-1']);
  // The person who vouched for the decision by confirming it is the one mentioned.
  assert.deepEqual(ws.comments[0].mention, { accountId: ISHAN.accountId, name: 'Ishan' });
  const after = await gatherDecisionEvidence(ws, EPIC);
  assert.ok(after.ok);
  assert.ok(!after.suspected.some((e) => e.sourceId === sync.sourceId));
});

test('a suspected conflict needs confirm or dismiss first, and a viewer who cannot open the page can do neither', async () => {
  const { ws, id } = await suspectedGrill();
  for (const how of ['accept', 'update', 'override']) assert.match(errorsOf(await resolveConflict(ws, EPIC, id, how, ISHAN, REASON)), /is a possible earlier decision: confirm it/);
  const outsider = { ...ws, canView: async () => false };
  for (const how of ['confirm', 'dismiss']) assert.match(errorsOf(await resolveConflict(outsider, EPIC, id, how, ISHAN)), /can't open what this conflict cites/);
  const [hidden] = (await readVerdict(outsider, EPIC))!.conflicts;
  assert.deepEqual([hidden.restricted, hidden.claim, hidden.evidence, hidden.tier], [true, '', [], undefined]);
  assert.deepEqual([await ws.records(), (await ws.getVerdict(EPIC))!.conflicts[0].status], [[], 'open']);
});

test('a confirm whose verdict save failed can be retried without a second record', async () => {
  const { ws, id } = await suspectedGrill();
  let down = true;
  const flaky = { ...ws, putVerdict: async (v: Parameters<typeof ws.putVerdict>[0]) => (down ? Promise.reject(new Error('storage down')) : ws.putVerdict(v)) };
  await assert.rejects(resolveConflict(flaky, EPIC, id, 'confirm', ISHAN), /storage down/);
  assert.deepEqual([(await ws.records()).map((r) => r.id), (await ws.getVerdict(EPIC))!.conflicts[0].id], [['DR-1'], id]);
  down = false;
  const res = await resolveConflict(flaky, EPIC, id, 'confirm', ISHAN);
  assert.ok(res.ok);
  assert.deepEqual([(await ws.records()).map((r) => r.id), res.conflictId], [['DR-1'], 'decision:DR-1']);
});

test('dismiss closes it for this epic only: the gate passes, a re-grill keeps it dismissed, another epic still sees the page', async () => {
  const { ws, sync, id } = await suspectedGrill();
  assert.ok((await resolveConflict(ws, EPIC, 'duplicate:KAPI-1', 'accept', ISHAN)).ok);
  ws.gates.add('KMOB');
  const res = await resolveConflict(ws, EPIC, id, 'dismiss', ISHAN, undefined, new Date('2026-11-13T12:00:00Z'));
  assert.ok(res.ok);
  const [c] = res.verdict.conflicts;
  assert.deepEqual([c.status, c.resolution, res.verdict.overall], ['dismissed', { how: 'dismissed', by: ISHAN, at: '2026-11-13T12:00:00.000Z' }, 'ready']);
  assert.deepEqual([await ws.records(), ws.logs.size], [[], 0]);
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
  assert.match(errorsOf(await resolveConflict(ws, EPIC, id, 'confirm', ISHAN)), /already dismissed/);
  // The agent raises the same page again: it stays dismissed. A grill that no longer raises it keeps it too.
  ws.epics[0].description += ' Load-test the cache layer first.';
  for (const conflicts of [[suspect(sync.sourceId), duplicate()], [duplicate()]]) {
    const again = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts }));
    assert.ok(again.ok);
    assert.deepEqual(again.verdict.conflicts.find((x) => x.id === id)!.resolution, c.resolution);
    assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
  }
  // KAPI-1 is about mobile too: its grill still gets the page, and its own conflict on it is open.
  assert.equal((await syncNotes(ws, 'KAPI-1'))?.sourceId, sync.sourceId);
  const theirs = await saveVerdict(ws, 'KAPI-1', JSON.stringify({ overall: 'conflicts', conflicts: [suspect(sync.sourceId)] }));
  assert.ok(theirs.ok);
  assert.equal(theirs.verdict.conflicts[0].status, 'open');
});

test('a verdict saved before the suspected tier still reads', async () => {
  const ws = fakeWorkspace(kestrel);
  const saved = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'ready', conflicts: [] }));
  assert.ok(saved.ok);
  const { suspectedPages, ...old } = saved.verdict.scanned;
  await ws.putVerdict({ ...saved.verdict, scanned: old });
  assert.deepEqual((await readVerdict(ws, EPIC))!.scanned, old);
});

// Kestrel as loaded on a site: Ishan loaded it (so he leads KMOB and KAPI, and wrote KMOB-1) and Kuldeep
// leads checkout-service. With twg, Teamwork Graph links the Kestrel Platform team (Kuldeep) to KAPI.
function owned(twg = true) {
  const ws = fakeWorkspace(kestrel, { 'Kuldeep Takhi': KULDEEP });
  ws.leads.set('KMOB', ISHAN);
  ws.leads.set('KAPI', ISHAN);
  ws.people.set(EPIC, [ISHAN.accountId]);
  if (twg) ws.teams.set('KAPI', { owners: [{ accountId: KULDEEP, name: 'Kuldeep Takhi', team: 'Kestrel Platform' }] });
  return ws;
}
const ownerConflict = (sourceId = KULDEEP) => ({ lens: 'owner', claim: 'made up', evidence: [{ sourceId, excerpt: 'made up' }] });
const CHECKOUT = 'checkout-service (component in KAPI)';

test('Owner lens on MOB-31, Teamwork Graph path: the checkout-service owner is not involved, from the graph', async () => {
  const res = await gatherOwnerEvidence(owned(), EPIC);
  assert.ok(res.ok);
  assert.deepEqual(res.areas.map((a) => [a.kind, a.name]), [['component', 'checkout-service'], ['project', 'KMOB']]);
  assert.deepEqual(res.owners, [
    { accountId: KULDEEP, name: 'Kuldeep Takhi', owns: [CHECKOUT], source: 'twg', via: 'Teamwork Graph · team Kestrel Platform', involved: false, team: 'Kestrel Platform' },
    { accountId: ISHAN.accountId, name: 'Ishan', owns: ['KMOB (project KMOB)'], source: 'jira', via: 'Jira · project lead', involved: true },
  ]);
  assert.equal(res.ownersFrom, 'Teamwork Graph and Jira');
  // KMOB-2 never names checkout-service, so it touches only its own project.
  const other = await gatherOwnerEvidence(owned(), 'KMOB-2');
  assert.ok(other.ok);
  assert.deepEqual(other.areas.map((a) => a.name), ['KMOB']);
});

test('Owner lens retries a failed Teamwork Graph call once; an owner says Teamwork Graph only when it came from it', async () => {
  const ws = owned();
  const calls: string[] = [];
  const err = { owners: [], error: 'User is not permitted to query this organization' };
  const flaky = { ...ws, teamOwners: async (id: string) => (calls.push(id), calls.filter((c) => c === id).length === 1 ? err : ws.teamOwners(id)) };
  const r = await gatherOwnerEvidence(flaky, EPIC);
  assert.ok(r.ok);
  const kuldeep = r.owners.find((o) => o.accountId === KULDEEP)!;
  assert.deepEqual([calls.length, kuldeep.source, kuldeep.via], [4, 'twg', 'Teamwork Graph · team Kestrel Platform']);
  calls.length = 0;
  const down = await gatherOwnerEvidence({ ...ws, teamOwners: async (id: string) => (calls.push(id), err) }, EPIC);
  assert.ok(down.ok);
  const lead = down.owners.find((o) => o.accountId === KULDEEP)!;
  assert.deepEqual([calls.length, lead.source, lead.via, down.ownersFrom], [4, 'jira', 'Jira · component lead', 'Jira; Teamwork Graph failed']);
});

test('Owner lens fallback: with Teamwork Graph empty or failing, the owner comes from Jira, never "no owners"', async () => {
  const empty = await gatherOwnerEvidence(owned(false), EPIC);
  assert.ok(empty.ok);
  assert.deepEqual(empty.owners[0], { accountId: KULDEEP, name: 'Kuldeep Takhi', owns: [CHECKOUT], source: 'jira', via: 'Jira · component lead', involved: false });
  assert.equal(empty.ownersFrom, 'Jira; Teamwork Graph returned nothing');
  const ws = owned(false);
  ws.teams.set('KAPI', { owners: [], error: 'App not allowlisted' });
  const failed = await gatherOwnerEvidence(ws, EPIC);
  assert.ok(failed.ok);
  assert.deepEqual([failed.owners[0].source, failed.ownersFrom], ['jira', 'Jira; Teamwork Graph failed']);
  // A component without a lead falls back to its project's lead (the fake mirrors Jira here).
  const noLead = fakeWorkspace({ ...kestrel, components: kestrel.components.map((c) => ({ ...c, lead: '' })) });
  noLead.leads.set('KAPI', ISHAN);
  const r = await gatherOwnerEvidence(noLead, EPIC);
  assert.ok(r.ok);
  assert.deepEqual(r.owners.map((o) => [o.name, o.owns]), [['Ishan', [CHECKOUT]]]);
});

test('save-verdict takes an uninvolved owner from the lens, and rejects unreturned, involved and repeated owners', async () => {
  const ws = owned();
  const res = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [ownerConflict()] }));
  assert.ok(res.ok);
  const [c] = res.verdict.conflicts;
  assert.deepEqual(
    [c.id, c.claim, c.owner, c.evidence[0]],
    [
      `owner:${KULDEEP}`,
      `Kuldeep Takhi owns ${CHECKOUT}, which this epic touches, and is not involved in it.`,
      'Kuldeep Takhi',
      { sourceType: 'owner', sourceId: KULDEEP, title: 'Kuldeep Takhi', link: '', excerpt: CHECKOUT, detail: 'Teamwork Graph · team Kestrel Platform' },
    ],
  );
  assert.deepEqual([res.verdict.scanned.owners, res.verdict.scanned.ownersFrom], [2, 'Teamwork Graph and Jira']);
  const bad = (conflicts: unknown[]) => saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts })).then(errorsOf);
  assert.match(await bad([ownerConflict('acc-nobody')]), /"acc-nobody" is not an owner the owner lens returned/);
  assert.match(await bad([ownerConflict(ISHAN.accountId)]), /already involved/);
  assert.match(await bad([ownerConflict(), ownerConflict()]), /two conflicts cite owner:acc-kuldeep/);
});

test('involve adds the owner as a watcher, does not stale the verdict, and the re-grill clears the conflict as fixed', async () => {
  const ws = owned();
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [ownerConflict()] }))).ok);
  const hash = epicHash((await ws.getEpic(EPIC))!);
  const res = await resolveConflict(ws, EPIC, `owner:${KULDEEP}`, 'involve', ISHAN, undefined, new Date('2026-11-15T12:00:00Z'));
  assert.ok(res.ok);
  assert.deepEqual(ws.watchers.get(EPIC), [KULDEEP]);
  assert.deepEqual([res.verdict.conflicts[0].status, res.verdict.conflicts[0].resolution], ['accepted', { how: 'involved', by: ISHAN, at: '2026-11-15T12:00:00.000Z' }]);
  assert.equal(epicHash((await ws.getEpic(EPIC))!), hash);
  assert.equal((await readVerdict(ws, EPIC))!.stale, false);
  ws.gates.add('KMOB');
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
  // Kuldeep is involved now, so the lens won't take him as a conflict and the agent sends none.
  assert.match(errorsOf(await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [ownerConflict()] }))), /already involved/);
  const again = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'ready', conflicts: [] }));
  assert.ok(again.ok);
  assert.deepEqual(again.verdict.conflicts.map((c) => [c.id, c.status, c.resolution?.how]), [[`owner:${KULDEEP}`, 'fixed', 'involved']]);
  // Involve is for owners only.
  const dup = owned();
  assert.ok((await saveVerdict(dup, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [duplicate()] }))).ok);
  assert.match(errorsOf(await resolveConflict(dup, EPIC, 'duplicate:KAPI-1', 'involve', ISHAN)), /only an owner can be involved/);
});

test('accept on an owner adds no watcher; override keeps the reason and writes no Decision Record', async () => {
  const ws = owned();
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [ownerConflict()] }))).ok);
  const go = await resolveConflict(ws, EPIC, `owner:${KULDEEP}`, 'override', ISHAN, 'Kuldeep reviews at design sign-off instead.');
  assert.ok(go.ok);
  assert.deepEqual([go.verdict.conflicts[0].status, go.verdict.conflicts[0].resolution?.reason, go.record], ['overridden', 'Kuldeep reviews at design sign-off instead.', undefined]);
  assert.deepEqual([await ws.records(), ws.comments, ws.logs.size, ws.watchers.size], [[], [], 0, 0]);
  const ok = owned();
  assert.ok((await saveVerdict(ok, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [ownerConflict()] }))).ok);
  assert.ok((await resolveConflict(ok, EPIC, `owner:${KULDEEP}`, 'accept', ISHAN)).ok);
  assert.equal(ok.watchers.size, 0);
});

test('decision, duplicate and owner conflicts carry over together, and the gate counts all three', async () => {
  const ws = owned();
  const all = JSON.stringify({ overall: 'conflicts', conflicts: [conflict((await adr007(ws)).sourceId), duplicate(), ownerConflict()] });
  assert.ok((await saveVerdict(ws, EPIC, all)).ok);
  ws.gates.add('KMOB');
  const open = await blocked(ws);
  assert.match(open, /3 open conflicts/);
  assert.ok(!/Kuldeep|checkout/.test(open));
  assert.ok((await resolveConflict(ws, EPIC, 'duplicate:KAPI-1', 'accept', ISHAN)).ok);
  assert.ok((await resolveConflict(ws, EPIC, `owner:${KULDEEP}`, 'accept', ISHAN)).ok);
  assert.match(await blocked(ws), /1 open conflict/);
  ws.epics[0].description += ' Load-test the cache layer first.';
  const res = await saveVerdict(ws, EPIC, all);
  assert.ok(res.ok);
  assert.deepEqual(res.verdict.conflicts.map((c) => [c.id.split(':')[0], c.status]), [['decision', 'open'], ['duplicate', 'accepted'], ['owner', 'accepted']]);
});

test('a verdict saved before the owner lens still reads', async () => {
  const ws = owned();
  const saved = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'ready', conflicts: [] }));
  assert.ok(saved.ok);
  const { owners, ownersFrom, ...old } = saved.verdict.scanned;
  await ws.putVerdict({ ...saved.verdict, scanned: old });
  assert.deepEqual((await readVerdict(ws, EPIC))!.scanned, old);
});

test('a Teamwork Graph team is one owner: one conflict per team, and involving one member clears the rest', async () => {
  const ws = owned();
  const team = (name: string) => ({ accountId: `acc-${name}`, name, team: 'Kestrel Platform' });
  ws.teams.set('KAPI', { owners: [{ ...team('Kuldeep Takhi'), accountId: KULDEEP }, team('Sam'), team('Ana')] });
  const res = await gatherOwnerEvidence(ws, EPIC);
  assert.ok(res.ok);
  assert.deepEqual(res.owners.filter((o) => o.source === 'twg').map((o) => o.involved), [false, false, false]);
  assert.match(errorsOf(await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [ownerConflict(), ownerConflict('acc-Sam')] }))), /members of team Kestrel Platform; keep one per team/);
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [ownerConflict()] }))).ok);
  assert.ok((await resolveConflict(ws, EPIC, `owner:${KULDEEP}`, 'involve', ISHAN)).ok);
  const after = await gatherOwnerEvidence(ws, EPIC);
  assert.ok(after.ok);
  assert.deepEqual(after.owners.map((o) => o.involved), [true, true, true, true]);
  assert.match(errorsOf(await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [ownerConflict('acc-Sam')] }))), /already involved/);
});

// MOB-31 grilled with all three lenses and the sync notes, then cleared the way the demo does it.
async function cleared(reason = REASON) {
  const ws = owned();
  const adr = await adr007(ws);
  const sync = (await syncNotes(ws))!;
  const all = [conflict(adr.sourceId), suspect(sync.sourceId), duplicate(), ownerConflict()];
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: all }))).ok);
  return { ws, adr, sync, all, resolve: () => resolveAll(ws, adr.sourceId, sync.sourceId, reason) };
}
async function resolveAll(ws: ReturnType<typeof owned>, adr: string, sync: string, reason: string) {
  for (const [id, how, why] of [[`decision:${adr}`, 'override', reason], [`decision:${sync}`, 'dismiss'], ['duplicate:KAPI-1', 'accept'], [`owner:${KULDEEP}`, 'involve']])
    assert.ok((await resolveConflict(ws, EPIC, id, how, ISHAN, why)).ok, id);
}
const NOW = new Date('2026-12-05T10:00:00Z');

test('Context Brief from a cleared MOB-31: five sections, every item linked to its source', async () => {
  const { ws, adr, resolve } = await cleared();
  await resolve();
  const res = await buildContextBrief(ws, EPIC, ISHAN, NOW);
  assert.ok(res.ok);
  const { content, brief } = res;
  assert.deepEqual(content.sections.map((s) => s.heading), ['Decided', 'Overridden', 'Related work', 'People', 'Risks']);
  for (const s of content.sections) for (const i of s.items) assert.ok(i.link || i.accountId, `${s.heading}: ${i.title} has no source`);
  const section = (h: string) => content.sections.find((s) => s.heading === h)!;
  const [over] = section('Overridden').items;
  assert.deepEqual([over.title, over.link, over.refs?.[0].title], [adr.title, adr.link, `New decision DR-1: ${kestrel.issues[0].summary}`]);
  assert.match(over.lines.join(' '), /Overridden by Ishan, 2026-.*Reason: Persisted queries/);
  assert.deepEqual(section('Related work').items.map((i) => [i.title.split(':')[0], i.lines[0]]), [['KAPI-1', 'Coordinating with it (Ishan, ' + over.lines[0].match(/\d{4}-\d\d-\d\d/)![0] + ').']]);
  assert.match(section('Related work').items[0].link!, /browse\/KAPI-1$/);
  const [owner, decider] = section('People').items;
  assert.deepEqual([owner.accountId, owner.lines[1].split(' (')[0], decider.title, decider.link], [KULDEEP, 'Involved as a watcher', 'Kuldeep Takhi (Platform)', adr.link]);
  assert.match(section('Decided').items[0].lines[0], /Considered and set aside/);
  assert.deepEqual([section('Risks').items, section('Risks').empty], [[], 'No past incidents bear on this epic.']);
  assert.match(content.header.join('\n'), /KMOB-1: Replace mobile REST API.*\nGrill cleared .* by Ishan\.\nScanned 8 decision pages, 0 Precedent records.*Owners from Teamwork Graph and Jira/);
  // The page: one per epic, in the decisions' space, linked from the epic.
  const page = ws.briefPages.get(brief.id)!;
  assert.deepEqual([page.space, page.title, await ws.brief(EPIC)], ['KDEC', 'Context Brief: KMOB-1', brief]);
  for (const h of ['Decided', 'Overridden', 'Related work', 'People', 'Risks']) assert.ok(page.storage.includes(`<h2>${h}</h2>`));
  assert.ok(page.storage.includes(`<a href="${adr.link}">`) && page.storage.includes(`<ri:user ri:account-id="${KULDEEP}" />`));
});

test('the Context Brief refuses while a conflict is open or marked Update, or the verdict is stale', async () => {
  const { ws, resolve } = await cleared();
  assert.match(errorsOf(await buildContextBrief(ws, 'KMOB-2', ISHAN)), /Grill this epic first/);
  assert.match(errorsOf(await buildContextBrief(ws, EPIC, ISHAN)), /4 conflicts are not resolved yet: .*ADR-007.*\(open\)/);
  await resolve();
  ws.epics[0].description += ' Load-test the cache layer first.';
  assert.match(errorsOf(await buildContextBrief(ws, EPIC, ISHAN)), /changed since it was grilled/);
  const fresh = await cleared();
  assert.ok((await resolveConflict(fresh.ws, EPIC, 'duplicate:KAPI-1', 'update', ISHAN)).ok);
  assert.match(errorsOf(await buildContextBrief(fresh.ws, EPIC, ISHAN)), /KAPI-1.*marked Update, waiting for a re-grill/);
  assert.equal(fresh.ws.briefPages.size + ws.briefPages.size, 0);
});

test('regenerating the Context Brief rewrites the same page', async () => {
  const { ws, resolve } = await cleared();
  await resolve();
  const first = await buildContextBrief(ws, EPIC, ISHAN, NOW);
  const again = await buildContextBrief(ws, EPIC, { accountId: 'acc-kuldeep', name: 'Kuldeep Takhi' }, new Date('2026-12-06T09:00:00Z'));
  assert.ok(first.ok && again.ok);
  assert.deepEqual([again.brief.id, again.brief.at, ws.briefPages.size], [first.brief.id, '2026-12-06T09:00:00.000Z', 1]);
  assert.match(ws.briefPages.get(first.brief.id)!.storage, /Generated 2026-12-06 by Kuldeep Takhi/);
});

test('the Context Brief escapes user text for Confluence storage format', async () => {
  const { ws, resolve } = await cleared('Use <script>alert(1)</script> & persisted queries ]]> now');
  await resolve();
  const res = await buildContextBrief(ws, EPIC, ISHAN, NOW);
  assert.ok(res.ok);
  const { storage } = ws.briefPages.get(res.brief.id)!;
  assert.ok(storage.includes('Use &lt;script&gt;alert(1)&lt;/script&gt; &amp; persisted queries ]]&gt; now'));
  assert.ok(!/<script|]]>|& persisted/.test(storage));
});

test("a source the generator can't open is counted in the brief, never named", async () => {
  const { ws, resolve } = await cleared();
  await resolve();
  const outsider = { ...ws, canViewIssue: async () => false };
  const res = await buildContextBrief(outsider, EPIC, ISHAN, NOW);
  assert.ok(res.ok);
  const { storage } = ws.briefPages.get(res.brief.id)!;
  assert.ok(!/KAPI-1|payload optimisation|Trim BFF/.test(storage));
  assert.match(storage, /1 resolved conflict cites a source Ishan can't open: counted here, not shown/);
  assert.match(storage, /<h2>Related work<\/h2><p>No overlapping work was found.<\/p>/);
});

const LESSON = 'load-test the cache layer first';
const RECOMMEND = 'Recommendation: load-test the cache layer first before any change to the API gateway or mobile routing.';
const RISK = 'The epic puts a new gateway in front of the mobile checkout path, the kind of change that caused INC-42, and plans no cache load test.';
const incident = (sourceId: string, excerpt = RECOMMEND) => ({ lens: 'incident', claim: RISK, evidence: [{ sourceId, excerpt }] });
async function inc42(ws = fakeWorkspace(kestrel), key = EPIC) {
  const res = await gatherIncidentEvidence(ws, key);
  assert.ok(res.ok);
  return res.postmortems.find((p) => p.title.startsWith('INC-42'));
}

test('Incident lens on MOB-31 returns INC-42 with its recommendation', async () => {
  const res = await gatherIncidentEvidence(fakeWorkspace(kestrel), EPIC);
  assert.ok(res.ok);
  assert.deepEqual([res.postmortems.map((p) => p.title), res.scanned], [['INC-42 Postmortem: checkout outage after API gateway change'], { postmortems: 1 }]);
  assert.ok(res.postmortems[0].text.includes(RECOMMEND));
  assert.match(res.postmortems[0].link, /^https:/);
  // Only pages labelled postmortem, and only on the epic's topic: KMOB-2 (partner GraphQL endpoint) shares no word with it.
  assert.equal(await inc42(fakeWorkspace(kestrel), 'KMOB-2'), undefined);
  assert.deepEqual(await gatherIncidentEvidence(fakeWorkspace(kestrel), 'NOPE-9'), { ok: false, errors: ['Epic NOPE-9 not found'] });
});

test('save-verdict accepts an incident conflict on a returned postmortem, and rejects bad ones', async () => {
  const ws = fakeWorkspace(kestrel);
  const page = (await inc42(ws))!;
  const adr = await adr007(ws);
  const bad = (...conflicts: object[]) => saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts })).then(errorsOf);
  assert.match(await bad(incident(adr.sourceId, 'We will not introduce a GraphQL gateway for mobile.')), /is not a postmortem the incident lens returned for KMOB-1/);
  assert.match(await bad(incident(page.sourceId, 'Load-test everything twice.')), /not a word-for-word quote from "INC-42/);
  assert.match(await bad(incident(page.sourceId), incident(page.sourceId)), new RegExp(`two conflicts cite incident:${page.sourceId}`));
  assert.match(await bad({ ...incident(page.sourceId), evidence: [] }), /exactly 1 item: the postmortem/);
  assert.match(errorsOf(await saveVerdict(ws, 'KMOB-2', JSON.stringify({ overall: 'conflicts', conflicts: [incident(page.sourceId)] }))), /not a postmortem the incident lens returned for KMOB-2/);
  // A page labelled both decision and postmortem is cited once, as one or the other.
  const pages = kestrel.pages.map((p) => (p.title.startsWith('INC-42') ? { ...p, labels: ['decision', 'postmortem'] } : p));
  const dual = fakeWorkspace({ ...kestrel, pages });
  const id = (await inc42(dual))!.sourceId;
  const asDecision = { ...conflict(id), evidence: [{ sourceId: id, excerpt: RECOMMEND }] };
  assert.match(errorsOf(await saveVerdict(dual, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [asDecision, incident(id)] }))), /cites a page that an incident conflict also cites/);
  assert.equal(await ws.getVerdict(EPIC), null);
  const res = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [{ ...incident(page.sourceId), link: 'https://evil.example' }] }));
  assert.ok(res.ok);
  const [c] = res.verdict.conflicts;
  assert.deepEqual(
    [c.id, c.lens, c.status, c.claim, c.evidence],
    [`incident:${page.sourceId}`, 'incident', 'open', RISK, [{ sourceType: 'page', sourceId: page.sourceId, title: page.title, link: page.link, space: 'KDEC', detail: '27 Jan 2026 · SEV-1', excerpt: RECOMMEND }]],
  );
  assert.equal(res.verdict.scanned.postmortems, 1);
});

test('Update on INC-42: the epic follows the lesson and the re-grill closes it as fixed; still flagged or unseen, it reopens', async () => {
  const marked = async () => {
    const ws = owned();
    const page = (await inc42(ws))!;
    assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [incident(page.sourceId)] }))).ok);
    const id = `incident:${page.sourceId}`;
    assert.match(errorsOf(await resolveConflict(ws, EPIC, id, 'confirm', ISHAN)), /is a past incident/);
    assert.ok((await resolveConflict(ws, EPIC, id, 'update', ISHAN)).ok);
    ws.gates.add('KMOB');
    assert.match(await blocked(ws), /1 conflict is marked Update/);
    ws.epics[0].description += ` Before the gateway takes traffic, ${LESSON}.`;
    assert.equal((await readVerdict(ws, EPIC))!.stale, true);
    return { ws, page, id };
  };
  const { ws, page, id } = await marked();
  const res = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'ready', conflicts: [] }));
  assert.ok(res.ok);
  assert.deepEqual([res.verdict.conflicts.map((c) => [c.id, c.status]), res.verdict.overall, await gateCheck(ws, EPIC)], [[[id, 'fixed']], 'ready', { pass: true }]);
  // The agent still flags it: the fix didn't take, so it is open again.
  const still = await marked();
  const again = await saveVerdict(still.ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [incident(page.sourceId)] }));
  assert.ok(again.ok);
  assert.deepEqual(again.verdict.conflicts.map((c) => [c.id, c.status, c.resolution]), [[id, 'open', undefined]]);
  // A grill whose search didn't return the postmortem never saw it, so its silence fixes nothing.
  const blind = await marked();
  const unseen = await saveVerdict({ ...blind.ws, postmortemPages: async () => [] }, EPIC, JSON.stringify({ overall: 'ready', conflicts: [] }));
  assert.ok(unseen.ok);
  assert.deepEqual(unseen.verdict.conflicts.map((c) => [c.id, c.status]), [[id, 'open']]);
});

test('accept on an incident is an acknowledgement; override keeps the reason, writes no record, and both reach the brief', async () => {
  for (const [how, reason, line] of [
    ['accept', undefined, /^Acknowledged: the epic already handles it \(Ishan, \d{4}-\d\d-\d\d\)\.$/],
    ['override', 'The cache layer was load-tested in November.', /^Overridden: going ahead without following it \(Ishan, .*\)\. Reason: The cache layer was load-tested in November\.$/],
  ] as const) {
    const ws = owned();
    const page = (await inc42(ws))!;
    assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [incident(page.sourceId)] }))).ok);
    const res = await resolveConflict(ws, EPIC, `incident:${page.sourceId}`, how, ISHAN, reason);
    assert.ok(res.ok);
    assert.deepEqual([res.verdict.conflicts[0].resolution?.reason, res.record, await ws.records(), ws.comments, ws.logs.size], [reason, undefined, [], [], 0]);
    const brief = await buildContextBrief(ws, EPIC, ISHAN, NOW);
    assert.ok(brief.ok);
    const [risk] = brief.content.sections.find((s) => s.heading === 'Risks')!.items;
    assert.match(risk.lines.at(-1)!, line);
  }
});

test('decision, duplicate, owner and incident conflicts carry over together, and the gate counts all four', async () => {
  const ws = owned();
  const page = (await inc42(ws))!;
  const all = JSON.stringify({ overall: 'conflicts', conflicts: [conflict((await adr007(ws)).sourceId), duplicate(), ownerConflict(), incident(page.sourceId)] });
  assert.ok((await saveVerdict(ws, EPIC, all)).ok);
  ws.gates.add('KMOB');
  const open = await blocked(ws);
  assert.match(open, /4 open conflicts/);
  assert.ok(!/INC-42|cache|Kuldeep/.test(open));
  for (const id of ['duplicate:KAPI-1', `owner:${KULDEEP}`, `incident:${page.sourceId}`]) assert.ok((await resolveConflict(ws, EPIC, id, 'accept', ISHAN)).ok, id);
  assert.match(await blocked(ws), /1 open conflict/);
  ws.epics[0].description += ' Payload budgets per screen.';
  const res = await saveVerdict(ws, EPIC, all);
  assert.ok(res.ok);
  assert.deepEqual(res.verdict.conflicts.map((c) => [c.lens, c.status]), [['decision', 'open'], ['duplicate', 'accepted'], ['owner', 'accepted'], ['incident', 'accepted']]);
});

test('a verdict saved before the incident lens still reads', async () => {
  const ws = owned();
  const saved = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'ready', conflicts: [] }));
  assert.ok(saved.ok);
  const { postmortems, ...old } = saved.verdict.scanned;
  await ws.putVerdict({ ...saved.verdict, scanned: old });
  assert.deepEqual((await readVerdict(ws, EPIC))!.scanned, old);
});

test('the demo arc in the fake: override, confirm then accept, coordinate, involve, update INC-42, re-grill, and the brief lists INC-42 under Risks', async () => {
  const ws = owned();
  const [adr, sync, page] = [await adr007(ws), (await syncNotes(ws))!, (await inc42(ws))!];
  assert.ok((await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [conflict(adr.sourceId), suspect(sync.sourceId), duplicate(), ownerConflict(), incident(page.sourceId)] }))).ok);
  ws.gates.add('KMOB');
  // The unconfirmed suspicion shows on the panel but doesn't hold the epic.
  assert.match(await blocked(ws), /4 open conflicts/);
  assert.ok((await resolveConflict(ws, EPIC, `decision:${adr.sourceId}`, 'override', ISHAN, REASON)).ok);
  const confirmed = await resolveConflict(ws, EPIC, `decision:${sync.sourceId}`, 'confirm', ISHAN);
  assert.ok(confirmed.ok);
  for (const [id, how] of [[confirmed.conflictId!, 'accept'], ['duplicate:KAPI-1', 'accept'], [`owner:${KULDEEP}`, 'involve'], [`incident:${page.sourceId}`, 'update']])
    assert.ok((await resolveConflict(ws, EPIC, id, how, ISHAN)).ok, id);
  ws.epics[0].description += ` Before the gateway takes traffic, ${LESSON}.`;
  assert.match(await blocked(ws), /changed since it was grilled/);
  // Re-grill: the agent cites the confirmed record and the overlap again; ADR-007 is superseded, Kuldeep is involved, INC-42 is followed.
  const cited = { ...conflict(confirmed.record!.id), owner: 'Ishan', evidence: [{ sourceId: confirmed.record!.id, excerpt: FREEZE }] };
  const res = await saveVerdict(ws, EPIC, JSON.stringify({ overall: 'conflicts', conflicts: [cited, duplicate()] }));
  assert.ok(res.ok);
  assert.deepEqual(
    res.verdict.conflicts.map((c) => [c.lens, c.status]),
    [['decision', 'accepted'], ['duplicate', 'accepted'], ['decision', 'overridden'], ['owner', 'fixed'], ['incident', 'fixed']],
  );
  assert.deepEqual(await gateCheck(ws, EPIC), { pass: true });
  const brief = await buildContextBrief(ws, EPIC, ISHAN, NOW);
  assert.ok(brief.ok);
  const section = (h: string) => brief.content.sections.find((s) => s.heading === h)!;
  const [risk] = section('Risks').items;
  assert.deepEqual(
    [section('Risks').items.length, risk.title, risk.link, risk.lines],
    [1, page.title, page.link, ['27 Jan 2026 · SEV-1', `Recommendation: “${RECOMMEND}”`, `Risk: ${RISK}`, 'Fixed: the epic was updated to follow it, and a re-grill confirmed it.']],
  );
  assert.equal(section('Decided').items[0].title, confirmed.record!.title);
  assert.match(brief.content.header.join('\n'), /, 1 postmortem\./);
  assert.ok(ws.briefPages.get(brief.brief.id)!.storage.includes(`<h2>Risks</h2><ul><li><strong><a href="${page.link}">INC-42 Postmortem`));
});

const PSP = { title: 'One payment provider this quarter', statement: 'We will not add a second payment provider this quarter.', rationale: 'PCI audit in Q1.' };
const AT = new Date('2026-12-05T10:00:00Z');

test('record-decision stores a record owned by the person running it, writes the Decision Log, and the next grill trusts it', async () => {
  const ws = fakeWorkspace(kestrel);
  // An owner or source in the input is ignored: both come from Precedent.
  const res = await recordDecision(ws, { ...PSP, title: `  ${PSP.title} `, owner: 'Mallory', source: 'the board' } as any, ISHAN, AT);
  assert.ok(res.ok);
  const r = res.record;
  assert.deepEqual(
    [r.id, r.title, r.statement, r.rationale, r.owner, r.decidedAt, r.source, r.space, r.status, r.supersedes, r.link],
    ['DR-1', `DR-1: ${PSP.title}`, PSP.statement, PSP.rationale, ISHAN, '2026-12-05', 'recorded in Rovo by Ishan', 'KDEC', 'active', undefined, 'https://kestrel.example/wiki/KDEC/decision-log'],
  );
  assert.deepEqual([await ws.records(), ws.logs.get('KDEC')], [[r], [r]]);
  const grill = await gatherDecisionEvidence(ws, EPIC);
  assert.ok(grill.ok);
  assert.equal(grill.scanned.decisionRecords, 1);
  assert.match(grill.trusted.find((e) => e.sourceId === 'DR-1')!.text, /Source: recorded in Rovo by Ishan\.\nDecision: We will not add a second payment provider/);
});

test('record-decision rejects a missing statement or rationale, text over the limits, and a supersedes the person cannot open or that is already superseded', async () => {
  const ws = fakeWorkspace(kestrel);
  const adr = await adr007(ws);
  for (const [input, error] of [
    [{ ...PSP, statement: '   ' }, /statement is required/],
    [{ ...PSP, rationale: undefined }, /rationale is required/],
    [{ ...PSP, title: 42 }, /title is required/],
    [{ ...PSP, title: 'x'.repeat(201) }, /title is longer than 200/],
    [{ ...PSP, statement: 'x'.repeat(1001) }, /statement is longer than 1000/],
    [{ ...PSP, rationale: 'x'.repeat(1001) }, /rationale is longer than 1000/],
    [{ ...PSP, supersedes: 'ADR-404' }, /not an active decision you can open/],
  ] as const)
    assert.match(errorsOf(await recordDecision(ws, input, ISHAN)), error);
  const outsider = { ...ws, canView: async (id: string) => id !== adr.sourceId };
  assert.match(errorsOf(await recordDecision({ ...outsider, decisionPages: async () => (await ws.decisionPages()).filter((p) => p.id !== adr.sourceId) }, { ...PSP, supersedes: adr.sourceId }, ISHAN)), /not an active decision you can open/);
  assert.deepEqual([await ws.records(), ws.logs.size], [[], 0]);
  assert.ok((await recordDecision(ws, { ...PSP, statement: 'Mobile may use GraphQL through persisted queries.', supersedes: adr.sourceId }, ISHAN)).ok);
  assert.match(errorsOf(await recordDecision(ws, { ...PSP, supersedes: adr.sourceId }, ISHAN)), /already superseded by DR-1/);
});

test('record-decision supersedes only what it names: a page or a record drops out of the next grill, kept and linked', async () => {
  const ws = fakeWorkspace(kestrel);
  const adr = await adr007(ws);
  const first = await recordDecision(ws, { ...PSP, statement: 'Mobile may use GraphQL through persisted queries.', supersedes: adr.sourceId }, ISHAN, AT);
  assert.ok(first.ok);
  assert.deepEqual([first.record.space, first.record.supersedes], ['KDEC', { id: adr.sourceId, title: adr.title, link: adr.link }]);
  const second = await recordDecision(ws, { ...PSP, statement: 'Mobile uses REST only, again.', supersedes: 'DR-1' }, ISHAN, AT);
  assert.ok(second.ok);
  const [dr1, dr2] = await ws.records();
  assert.deepEqual([dr1.status, dr1.supersededBy, dr1.statement, dr2.id, dr2.supersedes?.id], ['superseded', 'DR-2', 'Mobile may use GraphQL through persisted queries.', 'DR-2', 'DR-1']);
  const grill = await gatherDecisionEvidence(ws, EPIC);
  assert.ok(grill.ok);
  assert.deepEqual(grill.trusted.filter((e) => e.sourceId.startsWith('DR-') || e.sourceId === adr.sourceId).map((e) => e.sourceId), ['DR-2']);
  // Without `supersedes` nothing is superseded, even on the same topic.
  assert.ok((await recordDecision(ws, { ...PSP, statement: 'Mobile clients cache for 60 seconds.' }, ISHAN, AT)).ok);
  assert.deepEqual((await ws.records()).map((r) => r.status), ['superseded', 'active', 'active']);
});

test('a retried record-decision returns the first record and writes no second one', async () => {
  const ws = fakeWorkspace(kestrel);
  const adr = await adr007(ws);
  const once = await recordDecision(ws, PSP, ISHAN, AT);
  const twice = await recordDecision(ws, { ...PSP, statement: ' we will NOT add a second payment provider, this quarter ' }, ISHAN, AT);
  assert.ok(once.ok && twice.ok);
  assert.deepEqual([twice.record.id, twice.existing, (await ws.records()).length], ['DR-1', true, 1]);
  const s = { ...PSP, statement: 'Mobile may use GraphQL through persisted queries.', supersedes: adr.sourceId };
  const a = await recordDecision(ws, s, ISHAN, AT);
  const b = await recordDecision(ws, s, ISHAN, AT);
  assert.ok(a.ok && b.ok);
  assert.deepEqual([a.record.id, b.record.id, b.existing, (await ws.records()).length], ['DR-2', 'DR-2', true, 2]);
});

test('two record-decisions at the same moment get different ids and both are kept', async () => {
  const ws = fakeWorkspace(kestrel);
  const [a, b] = await Promise.all([recordDecision(ws, PSP, ISHAN), recordDecision(ws, { ...PSP, statement: 'Refunds settle within 5 days.' }, ISHAN)]);
  assert.ok(a.ok && b.ok);
  assert.deepEqual((await ws.records()).map((r) => r.id), ['DR-1', 'DR-2']);
});

test('find-decisions on "mobile API" after the demo override of ADR-007 answers with the new record and what it superseded', async () => {
  const { ws, source, id } = await grilled();
  assert.ok((await resolveConflict(ws, EPIC, id, 'override', ISHAN, REASON)).ok);
  const res = await findDecisions(ws, 'mobile API');
  assert.ok(res.ok);
  assert.deepEqual(res.searchedFor, ['mobile', 'api']);
  assert.ok((await findDecisions(ws, 'mobile APIs')).decisions?.some((d) => d.sourceId === 'DR-1'));
  assert.ok(!res.decisions.some((d) => d.sourceId === source.sourceId));
  const dr = res.decisions.find((d) => d.sourceId === 'DR-1')!;
  assert.deepEqual(
    [dr.title, dr.link, dr.status, dr.owner, dr.rationale, dr.supersedes],
    ['DR-1: Replace mobile REST API with a GraphQL gateway', 'https://kestrel.example/wiki/KDEC/decision-log', 'active', 'Ishan', REASON, { id: source.sourceId, title: source.title, link: source.link }],
  );
  assert.deepEqual(res.scanned, { decisionPages: 7, decisionRecords: 1 });
});

test('find-decisions reads a page decision, its owner and date; no match is an empty list with the scan counts', async () => {
  const ws = fakeWorkspace(kestrel);
  const res = await findDecisions(ws, 'webhooks');
  assert.ok(res.ok);
  assert.deepEqual(
    res.decisions.map((d) => [d.title, d.statement, d.owner, d.decidedAt]),
    [['ADR-008: Webhooks are delivered at least once, signed with HMAC', 'Merchant webhooks are at-least-once and HMAC-SHA256 signed; merchants dedupe by event id.', 'Dana Okafor (Payments Core)', '3 Apr 2026']],
  );
  // Plurals match singulars and back.
  for (const topic of ['webhook', 'Webhooks?']) assert.equal((await findDecisions(ws, topic)).decisions?.[0]?.title.slice(0, 7), 'ADR-008', topic);
  const none = await findDecisions(ws, 'quantum teleportation');
  assert.deepEqual(none, { ok: true, searchedFor: ['quantum', 'teleportation'], decisions: [], scanned: { decisionPages: 8, decisionRecords: 0 } });
  // A record the person can't open is never an answer.
  assert.ok((await recordDecision(ws, PSP, ISHAN)).ok);
  const outsider = { ...ws, canView: async (sourceId: string) => !sourceId.startsWith('DR-') };
  assert.deepEqual((await findDecisions(outsider, 'payment provider')).decisions?.some((d) => d.sourceId === 'DR-1'), false);
  assert.match(errorsOf(await findDecisions(ws, '  ')), /topic is required/);
});
