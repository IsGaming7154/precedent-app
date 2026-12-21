// Precedent core: pure domain logic. No Forge imports — all Atlassian I/O goes through Workspace.
import { createHash } from 'node:crypto';

export type Epic = { key: string; type: string; summary: string; description: string };
export type Source = { type: 'page' | 'record'; id: string; title: string; link: string; text: string; space: string };
// detail: an issue's status · project · assignee when it was cited; for an owner, where the ownership came from.
// An owner's sourceId is their account id and the excerpt is what they own that the epic touches.
export type Evidence = { sourceType: 'page' | 'record' | 'issue' | 'owner'; sourceId: string; title: string; link: string; excerpt: string; space?: string; detail?: string };
export type Issue = { key: string; summary: string; description: string; status: string; project: string; assignee?: string; parent?: string; link: string };
export type Person = { accountId: string; name: string };
// A Jira component or project, with its Jira lead (the component's own lead, else its project's).
export type Area = { kind: 'component' | 'project'; name: string; project: string; projectId: string; lead?: Person };
export type TeamOwner = Person & { team: string };
export type DecisionRecord = {
  id: string;
  space: string;
  title: string;
  statement: string;
  rationale: string;
  owner: Person;
  decidedAt: string;
  source: string;
  link: string;
  tier: 'trusted';
  status: 'active' | 'superseded';
  supersedes?: { id: string; title: string; link: string };
  supersededBy?: string;
  // The unlabelled page a Confirm promoted into this record: it never comes back as Suspected.
  fromPage?: string;
};
// involved: an owner Precedent added as a watcher of the epic (status accepted).
export type Resolution = { how: 'accepted' | 'overridden' | 'updated' | 'dismissed' | 'involved'; by: Person; at: string; reason?: string; record?: string };
export type Conflict = {
  id: string;
  lens: 'decision' | 'duplicate' | 'owner' | 'incident';
  // Decision lens only: trusted (labelled page or record) or suspected (found by search, not yet confirmed).
  // A duplicate's claim is the overlap explanation; rationale, decidedAt and owner stay empty.
  // An incident's claim is how the epic risks repeating it, its excerpt the postmortem's recommendation,
  // and its evidence detail the date and severity the postmortem states; the other fields stay empty.
  tier?: 'trusted' | 'suspected';
  claim: string;
  rationale: string;
  decidedAt: string;
  owner: string;
  evidence: Evidence[];
  // updated: the author changed the epic; the next grill turns it into fixed (gone) or open (still there).
  // dismissed: a suspected decision someone said is not a decision, for this epic only.
  status: 'open' | 'accepted' | 'overridden' | 'updated' | 'fixed' | 'dismissed';
  resolution?: Resolution;
  // Set when the viewer cannot open a cited source: the conflict is shown, its contents are not.
  restricted?: true;
};
export type Verdict = {
  epicKey: string;
  epicHash: string;
  createdAt: string;
  // openIssues, suspectedPages, owners and postmortems are missing on verdicts saved before their lens or tier existed.
  // ownersFrom says which path named the owners, e.g. "Jira; Teamwork Graph returned nothing".
  scanned: { decisionPages: number; decisionRecords: number; suspectedPages?: number; openIssues?: number; owners?: number; ownersFrom?: string; postmortems?: number };
  overall: 'ready' | 'conflicts';
  conflicts: Conflict[];
  // Set by readVerdict: the epic's summary or description changed since this verdict was saved.
  stale?: boolean;
};

export interface Workspace {
  getEpic(key: string): Promise<Epic | null>;
  // Pages labelled `decision`. With Precedent's own records they make the trusted tier.
  decisionPages(): Promise<Source[]>;
  // Pages matching any of the terms that are not labelled `decision` or `postmortem` and not Precedent's
  // own pages, as the person asking can see them: the suspected tier's candidates.
  suspectedPages(terms: string[]): Promise<Source[]>;
  // Pages labelled `postmortem` matching any of the terms, as the person asking can see them.
  postmortemPages(terms: string[]): Promise<Source[]>;
  // Whether the person asking can open this source right now.
  canView(sourceId: string): Promise<boolean>;
  // Issues whose status category isn't Done and whose text matches any of the terms, as the person asking can see them.
  openIssues(terms: string[]): Promise<Issue[]>;
  canViewIssue(key: string): Promise<boolean>;
  // Whether this issue no longer counts as overlapping work: Jira told the app it was deleted (its
  // issue-deleted event), or the person asking can see it is Done. The duplicate search only returns
  // open issues, so neither ever comes back to a re-grill.
  issueGone(key: string): Promise<boolean>;
  // Runs fn while no other change to this epic's stored verdict runs, so one can't overwrite another.
  locked<T>(epicKey: string, fn: () => Promise<T>): Promise<T>;
  getVerdict(epicKey: string): Promise<Verdict | null>;
  putVerdict(verdict: Verdict): Promise<void>;
  // The Decision Record index of record (every space).
  records(): Promise<DecisionRecord[]>;
  putRecords(records: DecisionRecord[]): Promise<void>;
  // Re-renders the space's Decision Log page from its records; returns the page link.
  writeDecisionLog(space: string, records: DecisionRecord[]): Promise<string>;
  // Account id for a person named on a decision, or null when nobody matches.
  findAccount(name: string): Promise<string | null>;
  // Comments on the epic, @mentioning the person (plain text when there is no account).
  comment(epicKey: string, mention: { accountId: string | null; name: string }, text: string): Promise<void>;
  // Whether a Jira admin switched the Gate on for this project (default off).
  gateEnabled(projectKey: string): Promise<boolean>;
  // Every Jira component and project the person asking can see, with its Jira lead.
  areas(): Promise<Area[]>;
  // Members of the Atlassian teams Teamwork Graph links to this project. Missing scopes come back
  // empty with no error, so empty means unknown; error is set when the call itself failed.
  teamOwners(projectId: string): Promise<{ owners: TeamOwner[]; error?: string }>;
  // Account ids of the epic's reporter, assignee and watchers, and of its children's assignees.
  involved(epicKey: string): Promise<string[]>;
  addWatcher(epicKey: string, accountId: string): Promise<void>;
  // The epic's Context Brief: creates its page in the space, or rewrites the one it made before (one
  // per epic), and links it from the epic. Runs as the user, so Confluence's own permissions apply.
  writeBrief(epicKey: string, space: string, title: string, storage: string, at: string): Promise<Brief>;
  brief(epicKey: string): Promise<Brief | null>;
}
export type Brief = { id: string; link: string; at: string };

// The verdict is keyed to the epic's text only: watchers, assignee, labels or status never stale it.
export const epicHash = (e: Epic) => createHash('sha256').update(`${e.summary}\n${e.description}`).digest('hex');
// An updated conflict isn't settled until a re-grill confirms the fix, so it holds the verdict too.
const unsettled = (c: Conflict) => c.status === 'open' || c.status === 'updated';
const overall = (conflicts: Conflict[]): Verdict['overall'] => (conflicts.some(unsettled) ? 'conflicts' : 'ready');

// Superseded decisions (page or record) drop out; active Precedent records join the pages.
// Pages come from a search run as the user; records come from app storage, so each one is
// checked against what the user can open before it becomes evidence.
async function trustedSources(ws: Workspace) {
  const [allPages, all] = await Promise.all([ws.decisionPages(), ws.records()]);
  const gone = new Set(all.flatMap((r) => (r.supersedes ? [r.supersedes.id] : [])));
  const pages = allPages.filter((p) => !gone.has(p.id));
  const active = all.filter((r) => !gone.has(r.id));
  const seen = await Promise.all(active.map((r) => ws.canView(r.id)));
  const records = active.filter((_, i) => seen[i]).map((r): Source => ({
    type: 'record',
    id: r.id,
    title: r.title,
    link: r.link,
    space: r.space,
    text: [`Status: Active. Owner: ${r.owner.name}. Decided: ${r.decidedAt}. Source: ${r.source}.`, `Decision: ${r.statement}`, `Rationale: ${r.rationale}`].join('\n'),
  }));
  const promoted = new Set(all.flatMap((r) => (r.fromPage ? [r.fromPage] : [])));
  return { sources: [...pages, ...records], records: all, superseded: gone, promoted, scanned: { decisionPages: pages.length, decisionRecords: records.length } };
}

// Suspected: unlabelled pages on the epic's topic. The search uses the duplicate lens's topicTerms, so it
// comes from the epic alone and save-verdict recomputes the same set. Trusted pages, superseded ones and
// pages a Confirm already made a record never come back as suspected.
// ponytail: first MAX.suspected hits in the search's own relevance order; widen if real decisions get missed.
async function suspectedSources(ws: Workspace, epic: Epic, trusted: Awaited<ReturnType<typeof trustedSources>>) {
  const terms = topicTerms(epic);
  const found = terms.length ? await ws.suspectedPages(terms) : [];
  const skip = new Set([...trusted.sources.map((s) => s.id), ...trusted.superseded, ...trusted.promoted]);
  return found.filter((p) => !skip.has(p.id)).slice(0, MAX.suspected);
}

const sent = (p: Source) => ({
  sourceId: p.id,
  title: p.title,
  link: p.link,
  text: p.text.slice(0, MAX.sourceText),
  ...(p.text.length > MAX.sourceText && { truncated: true }),
});

export async function gatherDecisionEvidence(ws: Workspace, epicKey: string) {
  const epic = await ws.getEpic(epicKey);
  if (!epic) return { ok: false as const, errors: [`Epic ${epicKey} not found`] };
  const trusted = await trustedSources(ws);
  const suspected = await suspectedSources(ws, epic, trusted);
  return {
    ok: true as const,
    epic,
    trusted: trusted.sources.map(sent),
    suspected: suspected.map(sent),
    scanned: { ...trusted.scanned, suspectedPages: suspected.length },
  };
}

// The epic's topic is its summary: its words, minus short and stop words, are OR-ed into a text search.
// It comes from the epic alone, so save-verdict recomputes the same candidates (the verdict is keyed to
// the same text), and only letters and digits ever reach JQL.
// ponytail: keyword topic from the summary only; recall is bounded by MAX.candidates. Let the agent
// propose terms (re-run at save) if real overlaps get missed.
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'not', 'our', 'are', 'its']);
export const topicTerms = (e: Pick<Epic, 'summary'>) => [...new Set(loose(e.summary).split(' ').filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, MAX.terms);

// Work elsewhere: the epic itself and its own children are not duplicates of it.
async function duplicateCandidates(ws: Workspace, epic: Epic) {
  const terms = topicTerms(epic);
  const found = terms.length ? await ws.openIssues(terms) : [];
  return { terms, issues: found.filter((i) => i.key !== epic.key && i.parent !== epic.key).slice(0, MAX.candidates) };
}
const issueText = (i: Issue) => `${i.summary}\n${i.description.slice(0, MAX.issueText)}`;

export async function gatherDuplicateEvidence(ws: Workspace, epicKey: string) {
  const epic = await ws.getEpic(epicKey);
  if (!epic) return { ok: false as const, errors: [`Epic ${epicKey} not found`] };
  const { terms, issues } = await duplicateCandidates(ws, epic);
  return {
    ok: true as const,
    epic,
    searchedFor: terms,
    candidates: issues.map((i) => ({
      issueKey: i.key,
      summary: i.summary,
      description: i.description.slice(0, MAX.issueText),
      status: i.status,
      project: i.project,
      assignee: i.assignee ?? null,
      link: i.link,
    })),
    scanned: { openIssues: issues.length },
  };
}

// team: the Teamwork Graph team that made them an owner.
type Owner = Person & { owns: string[]; source: 'twg' | 'jira'; via: string; involved: boolean; team?: string };

// Owner lens. The areas an epic touches are the Jira components named in its summary or description
// (whole words, ignoring case and punctuation: "checkout-service" matches "checkout service" but never
// just "checkout"), plus the epic's own project. They come from the epic's text and the site's
// components, so save-verdict recomputes the same set; a component is only ever named, never guessed.
// Owners come from Teamwork Graph first. It has no Jira components, so an area's graph owners are the
// members of the teams linked to its project. An empty graph answer means unknown (a missing scope is
// silent), never "no owners": the area then falls back to its Jira lead.
// A team is in the loop once any one of its members is, so its other members count as involved too,
// and save-verdict takes one conflict per team: involving one member clears the team.
// ponytail: MAX.areas areas and MAX.owners owners; the graph read takes 5 teams of 25 members each.
async function ownerScan(ws: Workspace, epic: Epic) {
  const text = ` ${loose(`${epic.summary} ${epic.description}`)} `;
  const project = epic.key.split('-')[0];
  const areas = (await ws.areas())
    .filter((a) => (a.kind === 'component' ? loose(a.name) && text.includes(` ${loose(a.name)} `) : a.project === project))
    .slice(0, MAX.areas);
  // Teamwork Graph errors come and go on demo sites ("User is not permitted to query this organization"):
  // one retry after a short pause, then the Jira fallback. ponytail: one fixed retry, backoff if one isn't enough.
  const askGraph = async (id: string) => {
    const first = await ws.teamOwners(id);
    if (!first.error) return first;
    await new Promise((r) => setTimeout(r, GRAPH_RETRY_MS));
    return ws.teamOwners(id);
  };
  const twg = new Map(await Promise.all([...new Set(areas.map((a) => a.projectId))].map(async (id) => [id, await askGraph(id)] as const)));
  const involved = new Set(await ws.involved(epic.key));
  const owners = new Map<string, Owner>();
  for (const a of areas) {
    const label = a.kind === 'component' ? `${a.name} (component in ${a.project})` : `${a.name} (project ${a.project})`;
    const graph = twg.get(a.projectId)!.owners;
    const inLoop = new Set(graph.filter((p) => involved.has(p.accountId)).map((p) => p.team));
    const found = graph.length
      ? graph.map((p) => ({ accountId: p.accountId, name: p.name, source: 'twg' as const, via: `Teamwork Graph · team ${p.team}`, team: p.team, involved: inLoop.has(p.team) }))
      : a.lead
        ? [{ ...a.lead, source: 'jira' as const, via: `Jira · ${a.kind} lead`, involved: false }]
        : [];
    for (const p of found) {
      const o = owners.get(p.accountId) ?? { ...p, owns: [], involved: p.involved || involved.has(p.accountId) };
      if (!o.owns.includes(label)) o.owns.push(label);
      owners.set(p.accountId, o);
    }
  }
  const list = [...owners.values()].slice(0, MAX.owners);
  const results = [...twg.values()];
  const graphSaid = results.some((r) => r.owners.length) ? '' : results.some((r) => r.error) ? 'Teamwork Graph failed' : 'Teamwork Graph returned nothing';
  const twgN = list.filter((o) => o.source === 'twg').length;
  const ownersFrom = !list.length
    ? `unknown: no Jira lead found and ${graphSaid}`
    : twgN === list.length
      ? 'Teamwork Graph'
      : twgN
        ? 'Teamwork Graph and Jira'
        : `Jira; ${graphSaid}`;
  return { areas, owners: list, ownersFrom };
}

export async function gatherOwnerEvidence(ws: Workspace, epicKey: string) {
  const epic = await ws.getEpic(epicKey);
  if (!epic) return { ok: false as const, errors: [`Epic ${epicKey} not found`] };
  const { areas, owners, ownersFrom } = await ownerScan(ws, epic);
  return {
    ok: true as const,
    epic,
    areas: areas.map((a) => ({ kind: a.kind, name: a.name, project: a.project })),
    owners: owners.map((o) => ({ accountId: o.accountId, name: o.name, owns: o.owns, source: o.source, via: o.via, involved: o.involved, ...(o.team && { team: o.team }) })),
    ownersFrom,
    scanned: { owners: owners.length },
  };
}

// Incident lens: pages labelled `postmortem` on the epic's topic (the same topicTerms as the other lenses,
// so save-verdict recomputes the same set). Labelled only: precise, cheap and recomputable, at the cost of
// missing postmortems nobody labelled. The agent decides whether the epic changes what failed.
// ponytail: first MAX.incidents hits in the search's relevance order; widen if real incidents get missed.
async function incidentSources(ws: Workspace, epic: Epic) {
  const terms = topicTerms(epic);
  return (terms.length ? await ws.postmortemPages(terms) : []).slice(0, MAX.incidents);
}

// The date and severity a postmortem states, from its own "Date:" and "Severity:" fields.
// ponytail: those two field names only; add more when real postmortems word them differently.
const stated = (text: string) => ['Date', 'Severity'].flatMap((f) => text.match(new RegExp(`\\b${f}:\\s*([^.\\n]{1,40})`, 'i'))?.[1].trim() ?? []).join(' · ');

export async function gatherIncidentEvidence(ws: Workspace, epicKey: string) {
  const epic = await ws.getEpic(epicKey);
  if (!epic) return { ok: false as const, errors: [`Epic ${epicKey} not found`] };
  const postmortems = await incidentSources(ws, epic);
  return { ok: true as const, epic, postmortems: postmortems.map(sent), scanned: { postmortems: postmortems.length } };
}

// ponytail: sourceText caps what one page sends to Rovo; Rovo's action-output limit is undocumented.
// A cut page can't be checked in full, so save-verdict refuses "ready" while any page is cut.
// ponytail: the duplicate lens sends at most `candidates` issues (newest-updated first) and `issueText`
// characters of each description; quotes are checked against the same cut text.
// ponytail: find-decisions answers with the `found` best matches only.
const GRAPH_RETRY_MS = 1000;
const MAX = { raw: 50_000, conflicts: 20, evidence: 5, claim: 500, rationale: 1000, excerpt: 1000, owner: 200, decidedAt: 50, sourceText: 20_000, terms: 8, candidates: 20, issueText: 2000, suspected: 10, areas: 10, owners: 20, incidents: 5, title: 200, found: 5 };

// Whether the person asking can open everything this conflict cites. An owner cites a person and the
// component or project names they own, which anyone in the panel may see.
const canOpen = async (ws: Workspace, c: Conflict) =>
  (
    await Promise.all(
      c.evidence.map((e) => (e.sourceType === 'owner' ? true : e.sourceType === 'issue' ? ws.canViewIssue(e.sourceId) : ws.canView(e.sourceId))),
    )
  ).every(Boolean);

// The stored verdict is shared by everyone who opens the epic, so each viewer only sees conflicts
// whose sources they can open themselves; the rest keep their place but lose their contents.
// A hidden conflict is built from scratch, not copied: only its lens and status reach the viewer.
// Its id (which names the page or issue) and its resolution (the reason can retell the source) do not.
export async function readVerdict(ws: Workspace, epicKey: string): Promise<Verdict | null> {
  const [verdict, epic] = await Promise.all([ws.getVerdict(epicKey), ws.getEpic(epicKey)]);
  if (!verdict) return null;
  const conflicts = await Promise.all(
    verdict.conflicts.map(async (c, i): Promise<Conflict> =>
      (await canOpen(ws, c)) ? c : { id: `restricted:${i}`, lens: c.lens, claim: '', rationale: '', decidedAt: '', owner: '', evidence: [], status: c.status, restricted: true },
    ),
  );
  return { ...verdict, conflicts, stale: !epic || epicHash(epic) !== verdict.epicHash };
}

// The Gate reads the stored verdict only (no LLM) and counts open conflicts for everyone, so its
// message carries counts, never decision content. Only epics in projects with the Gate on are held.
export async function gateCheck(ws: Workspace, epicKey: string): Promise<{ pass: true } | { pass: false; message: string }> {
  if (!(await ws.gateEnabled(epicKey.split('-')[0]))) return { pass: true };
  const [epic, verdict] = await Promise.all([ws.getEpic(epicKey), ws.getVerdict(epicKey)]);
  if (!epic || epic.type !== 'Epic') return { pass: true };
  const block = (why: string) => ({ pass: false as const, message: `Precedent: ${why} Open the Precedent panel on ${epicKey} to unblock it.` });
  if (!verdict) return block(`${epicKey} has not been grilled yet.`);
  if (epicHash(epic) !== verdict.epicHash) return block(`${epicKey} changed since it was grilled. Re-grill it.`);
  // An unconfirmed suspicion is weak evidence: it shows on the panel but doesn't hold the epic (PRD
  // story 14). Once confirmed it is a trusted conflict and holds it like any other.
  const n = verdict.conflicts.filter((c) => c.status === 'open' && c.tier !== 'suspected').length;
  if (n) return block(`${epicKey} has ${n} open conflict${n === 1 ? '' : 's'} to resolve.`);
  // Update is the author's word that the epic will change; only a re-grill turns it into fixed.
  const u = verdict.conflicts.filter((c) => c.status === 'updated').length;
  return u ? block(`${u} conflict${u === 1 ? ' is' : 's are'} marked Update on ${epicKey}. Edit the epic, then re-grill it to confirm the fix.`) : { pass: true };
}

// What one grill actually checked: the decisions it sent the agent in full (plus superseded ones,
// which no longer stand) and the candidate issues it sent.
// owners: every owner the owner lens returned, and whether they are involved in the epic.
// incidents: the postmortems it sent in full.
type Covered = { decisions: Set<string>; issues: Set<string>; owners: Map<string, boolean>; incidents: Set<string> };

// Re-grill: conflicts match across verdicts by id (lens + evidence source). Accepted, overridden and
// dismissed ones keep their resolution (a Dismiss lives on this epic's verdict only), updated ones reopen (the problem is still there), and new ones are open.
// Earlier conflicts that no longer appear: settled ones stay on the verdict as they were. An unsettled
// one clears (open drops, updated becomes fixed) only when every source it cites was covered by this
// grill, or is an issue that was deleted or is Done. Otherwise the agent never saw that source (no access,
// past the search limit, cut short), so its silence proves nothing: an open one stays open, and an
// updated one reopens, because this grill can't confirm the fix and an Update can't be resolved twice.
// Someone who can open the source then decides again; the Gate holds the epic either way.
// An owner who is now involved in the epic (Involve made them a watcher) is fixed, whatever was decided.
async function carryOver(ws: Workspace, prev: Verdict | null, next: Conflict[], covered: Covered): Promise<Conflict[]> {
  const before = prev?.conflicts ?? [];
  const old = new Map(before.map((c) => [c.id, c]));
  const matched = next.map((c) => {
    const p = old.get(c.id);
    return p && (p.status === 'accepted' || p.status === 'overridden' || p.status === 'dismissed') ?{ ...c, status: p.status, resolution: p.resolution } : c;
  });
  const gone = before.filter((p) => !next.some((c) => c.id === p.id));
  const seen = async (p: Conflict) =>
    (
      await Promise.all(
        p.evidence.map((e) =>
          p.lens === 'incident'
            ? covered.incidents.has(e.sourceId)
            : e.sourceType === 'owner'
            ? covered.owners.has(e.sourceId)
            : e.sourceType === 'issue'
              ? covered.issues.has(e.sourceId) || ws.issueGone(e.sourceId)
              : covered.decisions.has(e.sourceId),
        ),
      )
    ).every(Boolean);
  const checked = await Promise.all(gone.map((p) => !unsettled(p) || seen(p)));
  const reopen = ({ resolution, ...p }: Conflict): Conflict => ({ ...p, status: 'open' });
  const kept = gone.flatMap((p, i): Conflict[] =>
    p.lens === 'owner' && covered.owners.get(p.evidence[0]?.sourceId)
      ? [{ ...p, status: 'fixed' }]
      : !checked[i]
        ? [p.status === 'updated' ? reopen(p) : p]
        : p.status === 'open'
          ? []
          : [p.status === 'updated' ? { ...p, status: 'fixed' } : p],
  );
  return [...matched, ...kept];
}

// Quote matching ignores case, spacing and punctuation, so only the words have to be the page's own.
const loose = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// The agent's output is untrusted: everything is checked, and links/titles come from the scan, never the agent.
export async function saveVerdict(
  ws: Workspace,
  epicKey: string,
  raw: string,
  now = new Date(),
): Promise<{ ok: true; verdict: Verdict } | { ok: false; errors: string[] }> {
  const fail = (...errors: string[]) => ({ ok: false as const, errors });
  if (typeof raw !== 'string' || raw.length > MAX.raw) return fail(`verdict must be a JSON string of at most ${MAX.raw} characters`);
  let v: any;
  try {
    v = JSON.parse(raw);
  } catch {
    return fail('verdict is not valid JSON');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail('verdict must be a JSON object');
  const epic = await ws.getEpic(epicKey);
  if (!epic) return fail(`Epic ${epicKey} not found`);
  const [trusted, dup, own, inc] = await Promise.all([trustedSources(ws), duplicateCandidates(ws, epic), ownerScan(ws, epic), incidentSources(ws, epic)]);
  const scanned = new Map(trusted.sources.map((p) => [p.id, p]));
  const suspected = new Map((await suspectedSources(ws, epic, trusted)).map((p) => [p.id, p]));
  const candidates = new Map(dup.issues.map((i) => [i.key, i]));
  const owners = new Map(own.owners.map((o) => [o.accountId, o]));
  const incidents = new Map(inc.map((p) => [p.id, p]));

  const errors: string[] = [];
  const text = (value: unknown, path: string, max: number) => {
    if (typeof value !== 'string' || !value.trim()) errors.push(`${path} is required`);
    else if (value.length > max) errors.push(`${path} is longer than ${max} characters`);
    return String(value ?? '').trim();
  };
  if (v.overall !== 'ready' && v.overall !== 'conflicts') errors.push('overall must be "ready" or "conflicts"');
  if (!Array.isArray(v.conflicts)) return fail(...errors, 'conflicts must be an array');
  if (v.conflicts.length > MAX.conflicts) return fail(...errors, `at most ${MAX.conflicts} conflicts`);
  if ((v.overall === 'ready') !== (v.conflicts.length === 0)) errors.push('overall must be "ready" exactly when conflicts is empty');
  const cut = [...scanned.values()].filter((p) => p.text.length > MAX.sourceText).map((p) => `"${p.title}"`);
  if (v.overall === 'ready' && cut.length)
    errors.push(`cannot save "ready": ${cut.join(', ')} ${cut.length === 1 ? 'is' : 'are'} longer than ${MAX.sourceText} characters and could not be checked in full; tell the user to check ${cut.length === 1 ? 'it' : 'them'} by hand`);

  const quoted = (excerpt: unknown, source: string, title: string, at: string) => {
    if (typeof excerpt === 'string' && (!loose(excerpt) || !loose(source).includes(loose(excerpt))))
      errors.push(`${at}.excerpt is not a word-for-word quote from "${title}"; copy one continuous passage from its text`);
  };

  const conflicts: Conflict[] = v.conflicts.map((c: any, i: number): Conflict => {
    const at = `conflicts[${i}]`;
    if (c?.lens === 'duplicate') {
      const e = Array.isArray(c.evidence) && c.evidence.length === 1 ? c.evidence[0] : undefined;
      if (!e) errors.push(`${at}.evidence must have exactly 1 item: the overlapping issue`);
      const key = String(e?.sourceId ?? '');
      const issue = candidates.get(key);
      if (e && !issue) errors.push(`${at}.evidence[0].sourceId "${key}" is not an issue the duplicate lens returned for ${epic.key}`);
      if (issue) quoted(e.excerpt, issueText(issue), issue.key, `${at}.evidence[0]`);
      return {
        id: `duplicate:${key}`,
        lens: 'duplicate',
        claim: text(c.claim, `${at}.claim`, MAX.claim),
        rationale: '',
        decidedAt: '',
        owner: '',
        evidence: [
          {
            sourceType: 'issue',
            sourceId: key,
            title: issue ? `${issue.key}: ${issue.summary}` : '',
            link: issue?.link ?? '',
            detail: issue && [issue.status, issue.project, issue.assignee].filter(Boolean).join(' · '),
            excerpt: text(e?.excerpt, `${at}.evidence[0].excerpt`, MAX.excerpt),
          },
        ],
        status: 'open',
      };
    }
    // Only the account id is the agent's: the person, what they own and where that came from are ours.
    if (c?.lens === 'owner') {
      const e = Array.isArray(c.evidence) && c.evidence.length === 1 ? c.evidence[0] : undefined;
      if (!e) errors.push(`${at}.evidence must have exactly 1 item: the owner`);
      const id = String(e?.sourceId ?? '');
      const o = owners.get(id);
      if (e && !o) errors.push(`${at}.evidence[0].sourceId "${id}" is not an owner the owner lens returned for ${epic.key}`);
      if (o?.involved) errors.push(`${at}: ${o.name} is already involved in ${epic.key}, so they are not a conflict`);
      const owns = o?.owns.join(', ') ?? '';
      return {
        id: `owner:${id}`,
        lens: 'owner',
        claim: o ? `${o.name} owns ${owns}, which this epic touches, and is not involved in it.` : '',
        rationale: '',
        decidedAt: '',
        owner: o?.name ?? '',
        evidence: [{ sourceType: 'owner', sourceId: id, title: o?.name ?? '', link: '', excerpt: owns, detail: o?.via }],
        status: 'open',
      };
    }
    // A postmortem the lens returned; the excerpt is its recommendation, quoted from the page.
    if (c?.lens === 'incident') {
      const e = Array.isArray(c.evidence) && c.evidence.length === 1 ? c.evidence[0] : undefined;
      if (!e) errors.push(`${at}.evidence must have exactly 1 item: the postmortem`);
      const id = String(e?.sourceId ?? '');
      const page = incidents.get(id);
      if (e && !page) errors.push(`${at}.evidence[0].sourceId "${id}" is not a postmortem the incident lens returned for ${epic.key}`);
      if (page) quoted(e.excerpt, page.text, page.title, `${at}.evidence[0]`);
      return {
        id: `incident:${id}`,
        lens: 'incident',
        claim: text(c.claim, `${at}.claim`, MAX.claim),
        rationale: '',
        decidedAt: '',
        owner: '',
        evidence: [{ sourceType: 'page', sourceId: id, title: page?.title ?? '', link: page?.link ?? '', space: page?.space, detail: page && stated(page.text), excerpt: text(e?.excerpt, `${at}.evidence[0].excerpt`, MAX.excerpt) }],
        status: 'open',
      };
    }
    if (c?.lens !== 'decision') errors.push(`${at}.lens must be "decision", "duplicate", "owner" or "incident"`);
    if (c?.tier !== 'trusted' && c?.tier !== 'suspected') errors.push(`${at}.tier must be "trusted" or "suspected"`);
    // A suspected conflict cites exactly the one page the search found. The two sets never overlap, so
    // no page can be cited as both.
    const tier = c?.tier === 'suspected' ? 'suspected' : 'trusted';
    const rawEvidence: any[] = Array.isArray(c?.evidence) ? c.evidence : [];
    if (tier === 'suspected' && rawEvidence.length !== 1) errors.push(`${at}.evidence must have exactly 1 item: the suspected page`);
    else if (rawEvidence.length < 1 || rawEvidence.length > MAX.evidence) errors.push(`${at}.evidence must have 1 to ${MAX.evidence} items`);
    const evidence = rawEvidence.slice(0, MAX.evidence).map((e, j): Evidence => {
      const sourceId = String(e?.sourceId ?? '');
      const page = (tier === 'suspected' ? suspected : scanned).get(sourceId);
      if (!page)
        errors.push(
          tier === 'suspected'
            ? `${at}.evidence[${j}].sourceId "${sourceId}" is not a page in "suspected" for ${epic.key}`
            : `${at}.evidence[${j}].sourceId "${sourceId}" is not a scanned source`,
        );
      else quoted(e?.excerpt, page.text, page.title, `${at}.evidence[${j}]`);
      return {
        sourceType: page?.type ?? 'page',
        sourceId,
        title: page?.title ?? '',
        link: page?.link ?? '',
        space: page?.space,
        excerpt: text(e?.excerpt, `${at}.evidence[${j}].excerpt`, MAX.excerpt),
      };
    });
    return {
      id: `decision:${evidence[0]?.sourceId}`,
      lens: 'decision',
      tier,
      claim: text(c?.claim, `${at}.claim`, MAX.claim),
      rationale: text(c?.rationale, `${at}.rationale`, MAX.rationale),
      decidedAt: text(c?.decidedAt, `${at}.decidedAt`, MAX.decidedAt),
      owner: text(c?.owner, `${at}.owner`, MAX.owner),
      evidence,
      status: 'open',
    };
  });
  const ids = conflicts.map((c) => c.id);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice) errors.push(`two conflicts cite ${twice}; merge them into one`);
  const teams = conflicts.flatMap((c) => (c.lens === 'owner' ? [owners.get(c.evidence[0].sourceId)?.team] : [])).filter(Boolean);
  const team = teams.find((t, i) => teams.indexOf(t) !== i);
  if (team) errors.push(`two owner conflicts are members of team ${team}; keep one per team`);
  // A page labelled both `decision` and `postmortem` is one finding, not two.
  const asIncident = new Set(conflicts.flatMap((c) => (c.lens === 'incident' ? [c.evidence[0].sourceId] : [])));
  const both = conflicts.find((c) => c.lens === 'decision' && c.evidence.some((e) => asIncident.has(e.sourceId)));
  if (both) errors.push(`${both.id} cites a page that an incident conflict also cites; cite it once, as a decision or as an incident`);
  if (errors.length) return fail(...errors);

  // A page a Confirm promoted counts as checked: its record is in the trusted tier now.
  const full = (m: Map<string, Source>) => [...m.values()].filter((p) => p.text.length <= MAX.sourceText).map((p) => p.id);
  const covered: Covered = {
    decisions: new Set([...full(scanned), ...full(suspected), ...trusted.superseded, ...trusted.promoted]),
    issues: new Set(candidates.keys()),
    owners: new Map(own.owners.map((o) => [o.accountId, o.involved])),
    incidents: new Set(full(incidents)),
  };
  const verdict = await ws.locked(epic.key, async () => {
    const merged = await carryOver(ws, await ws.getVerdict(epic.key), conflicts, covered);
    const verdict: Verdict = {
      epicKey: epic.key,
      epicHash: epicHash(epic),
      createdAt: now.toISOString(),
      scanned: { ...trusted.scanned, suspectedPages: suspected.size, openIssues: dup.issues.length, owners: own.owners.length, ownersFrom: own.ownersFrom, postmortems: inc.length },
      overall: overall(merged),
      conflicts: merged,
    };
    await ws.putVerdict(verdict);
    return verdict;
  });
  return { ok: true, verdict };
}

// Every conflict ends in an explicit decision. Accept keeps the old decision; Update says the author
// will change the epic (the next grill checks it); Override replaces the decision with a new
// Decision Record, supersedes the old one (page or record) and tells its owner.
// On a duplicate, Accept means "coordinate" and Override means "proceed separately": there is no
// decision to supersede, so the reason stays on the conflict and no record is written. The same holds
// for an owner, which also takes Involve (add them as a watcher).
// A suspected decision is first confirmed (it becomes a trusted Decision Record and the conflict stays
// open, now citing that record) or dismissed (not a decision; closed for this epic only).
export async function resolveConflict(
  ws: Workspace,
  epicKey: string,
  conflictId: string,
  resolution: string,
  actor: Person,
  reason?: string,
  now = new Date(),
): Promise<Resolved> {
  const fail = (...errors: string[]) => ({ ok: false as const, errors });
  if (!['accept', 'update', 'override', 'confirm', 'dismiss', 'involve'].includes(resolution))
    return fail('resolution must be "accept", "update", "override", "confirm", "dismiss" or "involve"');
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (resolution === 'override' && !why) return fail('an override needs a reason');
  if (why.length > MAX.rationale) return fail(`reason is longer than ${MAX.rationale} characters`);
  // Under the epic's lock, so the verdict read here is still the stored one when it's written back.
  return ws.locked(epicKey, () => resolveLocked(ws, epicKey, conflictId, resolution, actor, why, now));
}

// conflictId: set when the resolution changed the conflict's id (a Confirm makes it cite the new record).
type Resolved = { ok: true; verdict: Verdict; record?: DecisionRecord; conflictId?: string; warning?: string } | { ok: false; errors: string[] };

// Next id from the highest one (records can be removed by the demo reset). Every write that makes a
// record (override, confirm, record-decision) reads and writes the index under the RECORDS lock, so two
// can't take the same id or drop each other's record.
// ponytail: the whole index is rewritten per new record, one writer at a time. Per-record keys + a
// counter if a site records faster than that.
const nextId = (records: DecisionRecord[]) => `DR-${Math.max(0, ...records.map((r) => Number(r.id.slice(3)) || 0)) + 1}`;
const RECORDS = 'records';

// The log is written first: if it fails nothing is stored and the resolution can simply be retried.
async function storeRecord(ws: Workspace, record: DecisionRecord, next: DecisionRecord[]) {
  record.link = await ws.writeDecisionLog(record.space, next.filter((r) => r.space === record.space));
  await ws.putRecords(next);
}
// The index with the new record added and the old decision, if it is a record, marked superseded by it
// (a page is superseded through the new record's `supersedes`; the page itself is never edited).
const supersede = (records: DecisionRecord[], oldId: string, record: DecisionRecord) => [
  ...records.map((r) => (r.id === oldId ? { ...r, status: 'superseded' as const, supersededBy: record.id } : r)),
  record,
];

async function resolveLocked(ws: Workspace, epicKey: string, conflictId: string, resolution: string, actor: Person, why: string, now: Date): Promise<Resolved> {
  const fail = (...errors: string[]) => ({ ok: false as const, errors });
  // One read: access is checked on the very conflict that gets changed.
  const [verdict, epic] = await Promise.all([ws.getVerdict(epicKey), ws.getEpic(epicKey)]);
  const c = verdict?.conflicts.find((x) => x.id === conflictId);
  if (!verdict || !c) return fail(`${epicKey} has no conflict ${conflictId}`);
  if (!(await canOpen(ws, c))) return fail("you can't open what this conflict cites, so you can't resolve it");
  if (!epic || epicHash(epic) !== verdict.epicHash) return fail(`${epicKey} changed since it was grilled; re-grill it first (resolutions carry over)`);
  if (c.status !== 'open') return fail(`conflict ${conflictId} is already ${c.status}`);
  const at = now.toISOString();
  const save = async (resolved: Conflict) => {
    const conflicts = verdict.conflicts.map((x) => (x.id === c.id ? resolved : x));
    const next = { ...verdict, conflicts, overall: overall(conflicts) };
    await ws.putVerdict(next);
    return next;
  };

  const suspected = c.tier === 'suspected';
  if ((resolution === 'confirm' || resolution === 'dismiss') !== suspected)
    return fail(
      suspected
        ? `${conflictId} is a possible earlier decision: confirm it (it becomes a trusted decision) or dismiss it first`
        : `only a possible earlier decision can be confirmed or dismissed; ${conflictId} is ${{ duplicate: 'overlapping work', owner: 'an owner', incident: 'a past incident', decision: 'a trusted decision' }[c.lens]}`,
    );
  if (resolution === 'dismiss') return { ok: true, verdict: await save({ ...c, status: 'dismissed', resolution: { how: 'dismissed', by: actor, at } }) };
  if (resolution === 'confirm') return confirmSuspected(ws, verdict, c, actor, save);

  // Involve: the owner becomes a watcher of the epic. Watchers aren't part of epicHash, so the verdict
  // stays current; the next grill sees them involved and marks the conflict fixed.
  if (resolution === 'involve') {
    if (c.lens !== 'owner') return fail(`only an owner can be involved; ${conflictId} is not an owner`);
    await ws.addWatcher(epicKey, c.evidence[0].sourceId);
    return { ok: true, verdict: await save({ ...c, status: 'accepted', resolution: { how: 'involved', by: actor, at } }) };
  }
  if (resolution === 'accept') return { ok: true, verdict: await save({ ...c, status: 'accepted', resolution: { how: 'accepted', by: actor, at } }) };
  if (resolution === 'update') return { ok: true, verdict: await save({ ...c, status: 'updated', resolution: { how: 'updated', by: actor, at } }) };

  if (c.lens !== 'decision') return { ok: true, verdict: await save({ ...c, status: 'overridden', resolution: { how: 'overridden', by: actor, at, reason: why } }) };

  const old = c.evidence[0];
  if (!old.space) return fail('this verdict predates Decision Records; re-grill the epic, then resolve again');
  const made = await ws.locked(RECORDS, async () => {
    const records = await ws.records();
    const successor = records.find((r) => r.supersedes?.id === old.sourceId);
    // A successor made by this epic's own grill while the conflict is still open means an earlier try
    // stored the record and then failed to save the verdict: finish that override, don't refuse it.
    const resumed = successor?.source === `grill of ${epicKey}` ? successor : undefined;
    if (successor && !resumed) return fail(`"${old.title}" was already superseded by ${successor.id}; re-grill the epic`);
    const prev = records.find((r) => r.id === old.sourceId);
    if (resumed) return { record: resumed, prev };
    const id = nextId(records);
    const record: DecisionRecord = {
      id,
      space: old.space!,
      title: `${id}: ${epic.summary}`,
      statement: `${epic.summary} (${epicKey}) goes ahead, overriding "${old.title}".`,
      rationale: why,
      owner: actor,
      decidedAt: at.slice(0, 10),
      source: `grill of ${epicKey}`,
      link: '',
      tier: 'trusted',
      status: 'active',
      supersedes: { id: old.sourceId, title: old.title, link: old.link },
    };
    await storeRecord(ws, record, supersede(records, old.sourceId, record));
    return { record, prev };
  });
  if (!('record' in made)) return made;
  const { record, prev } = made;
  // The conflict repeats the record (on a resumed override: the first try's author and reason).
  const saved = await save({ ...c, status: 'overridden', resolution: { how: 'overridden', by: record.owner, at, reason: record.rationale, record: record.id } });

  const name = prev ? prev.owner.name : c.owner.replace(/\s*\(.*\)\s*$/, '');
  // Everyone who can see the epic reads this comment, so it doesn't name the old decision: the
  // Decision Log it links to does, for those who can open it.
  const text = ` ${record.owner.name} overrode a past decision on ${epicKey}. Reason: ${record.rationale} The new decision is ${record.id} in the Decision Log: ${record.link}`;
  // The override is already saved: a failed owner lookup or comment is a warning, not a failure.
  const warning = await (async () => ws.comment(epicKey, { accountId: prev ? prev.owner.accountId : await ws.findAccount(name), name }, text))().then(
    () => undefined,
    (e) => `The override is saved, but the comment mentioning ${name} failed: ${e}`,
  );
  return { ok: true, verdict: saved, record, ...(warning && { warning }) };
}

// Confirm: the page's decision becomes a trusted Decision Record in the page's space, and the conflict
// stays open, now citing the record (id decision:<record id>, so later grills that cite the record
// carry its resolution over). The record's statement is the quote the agent showed from the page,
// checked word for word at save time. Its owner is the person who confirmed it (from Jira, never the
// agent): they vouch for it, and a later override mentions them. Rationale and date are the agent's
// reading of the page ("Not stated on the page" when it says nothing), shown on the card before Confirm.
// Write order: Decision Log, record index, then the verdict. A record already made from this page
// (another epic's Confirm, or a try whose verdict save failed) is reused, so a retry never makes two.
async function confirmSuspected(ws: Workspace, verdict: Verdict, c: Conflict, actor: Person, save: (c: Conflict) => Promise<Verdict>): Promise<Resolved> {
  const fail = (...errors: string[]) => ({ ok: false as const, errors });
  const page = c.evidence[0];
  if (!page?.space) return fail('this conflict has no page to confirm; re-grill the epic');
  const made = await ws.locked(RECORDS, async () => {
    const records = await ws.records();
    const found = records.find((r) => r.fromPage === page.sourceId);
    if (found?.status === 'superseded') return fail(`"${page.title}" was confirmed as ${found.id}, which ${found.supersededBy} has since superseded; re-grill the epic`);
    const id = `decision:${found?.id ?? nextId(records)}`;
    if (verdict.conflicts.some((x) => x.id === id)) return fail(`this verdict already has ${id}; re-grill the epic`);
    if (found) return { record: found, id };
    const rid = nextId(records);
    const record: DecisionRecord = {
      id: rid,
      space: page.space!,
      title: `${rid}: ${page.title}`,
      statement: page.excerpt,
      rationale: c.rationale,
      owner: actor,
      decidedAt: c.decidedAt,
      source: page.link,
      link: '',
      tier: 'trusted',
      status: 'active',
      fromPage: page.sourceId,
    };
    await storeRecord(ws, record, [...records, record]);
    return { record, id };
  });
  if (!('record' in made)) return made;
  const { record, id } = made;
  const evidence: Evidence = { sourceType: 'record', sourceId: record.id, title: record.title, link: record.link, space: record.space, excerpt: record.statement };
  // The card now shows the record, not the agent's reading: the owner is the confirmer.
  const saved = await save({ ...c, id, tier: 'trusted', owner: record.owner.name, rationale: record.rationale, decidedAt: record.decidedAt, evidence: [evidence] });
  return { ok: true, verdict: saved, record, conflictId: id };
}

export type RecordInput = { title?: unknown; statement?: unknown; rationale?: unknown; supersedes?: unknown; space?: unknown };

// record-decision: a decision made outside a grill (another agent, a chat) lands in the Decision Log, and
// every later grill checks epics against it. The input is untrusted: the owner is the person running it
// (from Jira, never the input), the source says how it got in, and a rationale is required.
// It supersedes a decision only when `supersedes` names one that is active and the person can open: a new
// linked record, the old decision kept. There is no epic, so nobody is mentioned; the Decision Log shows it.
// Space: the superseded decision's, else `space` if it already holds decisions, else the trusted decisions'
// (as the brief picks it). A retry (Rovo may call twice) returns the record the first call made.
export async function recordDecision(
  ws: Workspace,
  input: RecordInput,
  actor: Person,
  now = new Date(),
): Promise<{ ok: true; record: DecisionRecord; existing?: true } | { ok: false; errors: string[] }> {
  const fail = (...errors: string[]) => ({ ok: false as const, errors });
  const errors: string[] = [];
  const text = (v: unknown, name: string, max: number, required = true) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (required && !s) errors.push(`${name} is required`);
    else if (s.length > max) errors.push(`${name} is longer than ${max} characters`);
    return s;
  };
  const title = text(input.title, 'title', MAX.title);
  const statement = text(input.statement, 'statement', MAX.excerpt);
  const rationale = text(input.rationale, 'rationale', MAX.rationale);
  const supersedes = text(input.supersedes, 'supersedes', MAX.title, false);
  const space = text(input.space, 'space', MAX.title, false);
  if (errors.length) return fail(...errors);

  return ws.locked(RECORDS, async () => {
    const trusted = await trustedSources(ws);
    const same = (r: DecisionRecord) => r.status === 'active' && loose(r.statement) === loose(statement);
    const old = supersedes ? trusted.sources.find((s) => s.id === supersedes) : undefined;
    if (supersedes && !old) {
      const by = trusted.records.find((r) => r.supersedes?.id === supersedes);
      if (by && same(by) && (await ws.canView(by.id))) return { ok: true as const, record: by, existing: true as const };
      return fail(by ? `"${supersedes}" was already superseded by ${by.id}` : `"${supersedes}" is not an active decision you can open; pass the sourceId find-decisions returned`);
    }
    const where = old?.space ?? (trusted.sources.some((s) => s.space === space) ? space : trusted.sources[0]?.space);
    if (!where) return fail('No Confluence space with decisions was found to record this in. Label a decision page "decision" first.');
    const done = trusted.records.find((r) => same(r) && r.space === where);
    if (done) return (await ws.canView(done.id)) ? { ok: true as const, record: done, existing: true as const } : fail("you can't open that space's Decision Log");
    const id = nextId(trusted.records);
    const record: DecisionRecord = {
      id,
      space: where,
      title: `${id}: ${title}`,
      statement,
      rationale,
      owner: actor,
      decidedAt: now.toISOString().slice(0, 10),
      source: `recorded in Rovo by ${actor.name}`,
      link: '',
      tier: 'trusted',
      status: 'active',
      ...(old && { supersedes: { id: old.id, title: old.title, link: old.link } }),
    };
    await storeRecord(ws, record, old ? supersede(trusted.records, old.id, record) : [...trusted.records, record]);
    return { ok: true as const, record };
  });
}

// A field a page or record states as "Name: value" (records render the same Owner/Decided/Decision layout).
const field = (text: string, name: string, pattern = '[^.\\n]{1,80}') => text.match(new RegExp(`\\b${name}:\\s*(${pattern})`, 'i'))?.[1].trim() ?? '';

// "What did we decide about X?": the trusted decisions (labelled pages and active records the person can
// open) whose title or text holds any of the topic's words, most words matched first. Superseded ones are
// already gone; a current record says what it replaced. An empty list with the scan counts means none.
// Words match whole, with a trailing "s" dropped on both sides, so "APIs" finds "API".
// ponytail: plural "s" only ("decided" still misses "decision"); MAX.found best matches.
export async function findDecisions(ws: Workspace, topic: unknown) {
  if (typeof topic !== 'string' || !topic.trim() || topic.length > MAX.claim) return { ok: false as const, errors: [`topic is required, at most ${MAX.claim} characters`] };
  const terms = topicTerms({ summary: topic });
  const stem = (w: string) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);
  const want = new Set(terms.map(stem));
  const trusted = await trustedSources(ws);
  const records = new Map(trusted.records.map((r) => [r.id, r]));
  const hits = trusted.sources
    .map((s) => ({ s, n: new Set(loose(`${s.title} ${s.text}`).split(' ').map(stem).filter((w) => want.has(w))).size }))
    .filter((h) => h.n)
    .sort((a, b) => b.n - a.n)
    .slice(0, MAX.found);
  const decisions = hits.map(({ s }) => {
    const r = records.get(s.id);
    const base = { sourceId: s.id, title: s.title, link: s.link, space: s.space, status: 'active' as const };
    return r
      ? { ...base, statement: r.statement, rationale: r.rationale, owner: r.owner.name, decidedAt: r.decidedAt, source: r.source, ...(r.supersedes && { supersedes: r.supersedes }) }
      : { ...base, statement: field(s.text, 'Decision', '[^\\n]+').slice(0, MAX.excerpt) || s.text.slice(0, 300), owner: field(s.text, 'Owner'), decidedAt: field(s.text, 'Decided') };
  });
  return { ok: true as const, searchedFor: terms, decisions, scanned: trusted.scanned };
}

// Storage-format text: everything built from user or agent text is escaped before it reaches Confluence.
export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Context Brief. Every item names its source: a page, record or issue by link, a person by account id.
export type BriefItem = { title: string; link?: string; accountId?: string; lines: string[]; refs?: { title: string; link: string }[] };
export type BriefSection = { heading: 'Decided' | 'Overridden' | 'Related work' | 'People' | 'Risks'; items: BriefItem[]; empty: string };
export type ContextBrief = { title: string; header: string[]; sections: BriefSection[] };

// Why the brief can't be built yet, or '' when the grill has cleared: a verdict exists, it is current,
// and nothing is open or marked Update. An open suspicion counts too: it must be confirmed or dismissed.
export function briefBlocked(v: Verdict | null) {
  if (!v) return 'Grill this epic first.';
  if (v.stale) return 'The epic changed since it was grilled. Re-grill it first.';
  const left = v.conflicts.filter(unsettled);
  const name = (c: Conflict) => (c.restricted ? "a conflict you can't open" : `${c.evidence[0]?.title} (${c.status === 'updated' ? 'marked Update, waiting for a re-grill' : 'open'})`);
  return left.length ? `${left.length} conflict${left.length === 1 ? ' is' : 's are'} not resolved yet: ${left.map(name).join('; ')}.` : '';
}

const day = (iso: string) => iso.slice(0, 10);

// Built from the generating user's own readVerdict, so a source they can't open never reaches the page:
// its conflict is counted in the header, never named. The page is written as them into the space of the
// decisions it cites (else the first trusted decision's space), so Confluence's permissions apply to it.
export async function buildContextBrief(ws: Workspace, epicKey: string, actor: Person, now = new Date()) {
  const fail = (...errors: string[]) => ({ ok: false as const, errors });
  const [v, epic] = await Promise.all([readVerdict(ws, epicKey), ws.getEpic(epicKey)]);
  const blocked = briefBlocked(v);
  if (blocked || !v || !epic) return fail(`The Context Brief unlocks when the grill has cleared. ${blocked}`);
  const records = await ws.records();
  const shown = v.conflicts.filter((c) => !c.restricted);
  const hidden = v.conflicts.length - shown.length;
  const of = (lens: Conflict['lens'], ...status: Conflict['status'][]) => shown.filter((c) => c.lens === lens && status.includes(c.status));
  const by = (c: Conflict) => (c.resolution ? `${c.resolution.by.name}, ${day(c.resolution.at)}` : '');
  const reason = (c: Conflict) => (c.resolution?.reason ? ` Reason: ${c.resolution.reason}` : '');
  const src = (c: Conflict) => ({ title: c.evidence[0].title, link: c.evidence[0].link });

  const decided = of('decision', 'accepted', 'fixed').map((c): BriefItem => ({
    ...src(c),
    lines: [`“${c.evidence[0].excerpt}”`, `Owner ${c.owner} · decided ${c.decidedAt}`, c.status === 'fixed' ? 'The epic was changed to comply; a re-grill confirmed it.' : `Accepted by ${by(c)}: the epic complies.`],
  }));
  // Dismissed suspicions stay visible as one line each: someone looked and said it isn't a decision.
  const setAside = of('decision', 'dismissed').map((c): BriefItem => ({ ...src(c), lines: [`Considered and set aside: dismissed as not a decision by ${by(c)}.`] }));
  const overridden = of('decision', 'overridden').map((c): BriefItem => {
    const record = records.find((r) => r.id === c.resolution?.record);
    return {
      ...src(c),
      lines: [`Superseded. Overridden by ${by(c)}.${reason(c)}`, `Owner of the old decision: ${c.owner}`],
      refs: record ? [{ title: `New decision ${record.title}`, link: record.link }] : [],
    };
  });
  const DUP = { accepted: 'Coordinating with it', overridden: 'Proceeding separately from it', fixed: 'No longer overlapping: Done or deleted at the last re-grill' } as Record<string, string>;
  const related = of('duplicate', 'accepted', 'overridden', 'fixed').map((c): BriefItem => ({
    ...src(c),
    lines: [`${DUP[c.status]}${c.resolution && c.status !== 'fixed' ? ` (${by(c)})` : ''}.${c.status === 'overridden' ? reason(c) : ''}`, `Overlap: ${c.claim}`, ...(c.evidence[0].detail ? [c.evidence[0].detail] : [])],
  }));
  const OWNER = { involved: 'Involved as a watcher', accepted: 'Noted, not involved', overridden: 'Proceeding without them' } as Record<string, string>;
  const owners = of('owner', 'accepted', 'overridden', 'fixed').map((c): BriefItem => ({
    title: c.evidence[0].title,
    accountId: c.evidence[0].sourceId,
    lines: [
      `Owns ${c.evidence[0].excerpt} · ${c.evidence[0].detail}`,
      c.status === 'fixed' ? 'Involved in the epic at the last re-grill.' : `${OWNER[c.resolution?.how ?? ''] ?? 'Resolved'} (${by(c)}).${c.status === 'overridden' ? reason(c) : ''}`,
    ],
  }));
  // Past incidents the epic risked repeating, each with its recommendation and how the grill settled it.
  const INC = { accepted: 'Acknowledged: the epic already handles it', overridden: 'Overridden: going ahead without following it', fixed: 'Fixed: the epic was updated to follow it, and a re-grill confirmed it' } as Record<string, string>;
  const risks = of('incident', 'accepted', 'overridden', 'fixed').map((c): BriefItem => ({
    ...src(c),
    lines: [
      ...(c.evidence[0].detail ? [c.evidence[0].detail] : []),
      `Recommendation: “${c.evidence[0].excerpt}”`,
      `Risk: ${c.claim}`,
      `${INC[c.status]}${c.resolution && c.status !== 'fixed' ? ` (${by(c)})` : ''}.${c.status === 'overridden' ? reason(c) : ''}`,
    ],
  }));
  // Decision owners: a Precedent record knows its owner's account; a page owner is named as the page says.
  const deciders = of('decision', 'accepted', 'fixed', 'overridden').map((c): BriefItem => {
    const record = records.find((r) => r.id === c.evidence[0].sourceId);
    return {
      ...(record ? { title: record.owner.name, accountId: record.owner.accountId } : { title: c.owner, link: c.evidence[0].link }),
      lines: [`Owner of ${c.evidence[0].title}${c.status === 'overridden' ? '; mentioned on the epic when it was overridden' : ''}.`],
    };
  });

  const last = shown.flatMap((c) => (c.resolution ? [c.resolution] : [])).sort((a, b) => b.at.localeCompare(a.at))[0];
  const s = v.scanned;
  const n = (k: number | undefined, one: string, many: string) => (k === undefined ? [] : [`${k} ${k === 1 ? one : many}`]);
  const counts = [
    ...n(s.decisionPages, 'decision page', 'decision pages'),
    ...n(s.decisionRecords, 'Precedent record', 'Precedent records'),
    ...n(s.suspectedPages, 'other page on the topic', 'other pages on the topic'),
    ...n(s.openIssues, 'open issue', 'open issues'),
    ...n(s.owners, 'owner', 'owners'),
    ...n(s.postmortems, 'postmortem', 'postmortems'),
  ];
  const content: ContextBrief = {
    title: `Context Brief: ${epic.key}`,
    header: [
      `${epic.key}: ${epic.summary}`,
      last ? `Grill cleared ${day(last.at)} by ${last.by.name}.` : `Grill cleared ${day(v.createdAt)} with no conflicts.`,
      `Scanned ${counts.join(', ')}.${s.ownersFrom ? ` Owners from ${s.ownersFrom}.` : ''}`,
      ...(hidden ? [`${hidden} resolved conflict${hidden === 1 ? ' cites a source' : 's cite sources'} ${actor.name} can't open: counted here, not shown.`] : []),
      `Generated ${day(now.toISOString())} by ${actor.name} from what they can open. Regenerating updates this page.`,
    ],
    sections: [
      { heading: 'Decided', items: [...decided, ...setAside], empty: 'No past decisions bear on this epic.' },
      { heading: 'Overridden', items: overridden, empty: 'No decisions were overridden.' },
      { heading: 'Related work', items: related, empty: 'No overlapping work was found.' },
      { heading: 'People', items: [...owners, ...deciders], empty: 'No owners or decision owners to note.' },
      { heading: 'Risks', items: risks, empty: 'No past incidents bear on this epic.' },
    ],
  };
  const space = shown.flatMap((c) => c.evidence.map((e) => e.space)).find(Boolean) ?? (await trustedSources(ws)).sources[0]?.space;
  if (!space) return fail('No Confluence space with decisions was found to write the brief to. Label a decision page "decision" first.');
  const brief = await ws.writeBrief(epic.key, space, content.title, renderBrief(content), now.toISOString());
  return { ok: true as const, brief, content };
}

export function renderBrief(b: ContextBrief) {
  const ref = (i: { title: string; link?: string; accountId?: string }) =>
    i.accountId ? `<ac:link><ri:user ri:account-id="${esc(i.accountId)}" /></ac:link>` : i.link ? `<a href="${esc(i.link)}">${esc(i.title)}</a>` : esc(i.title);
  const item = (i: BriefItem) =>
    `<li><strong>${ref(i)}</strong>${i.lines.map((l) => `<br/>${esc(l)}`).join('')}${(i.refs ?? []).map((r) => `<br/>${ref(r)}`).join('')}</li>`;
  return [
    ...b.header.map((h, i) => (i ? `<p>${esc(h)}</p>` : `<p><strong>${esc(h)}</strong></p>`)),
    ...b.sections.map((s) => `<h2>${s.heading}</h2>${s.items.length ? `<ul>${s.items.map(item).join('')}</ul>` : `<p>${esc(s.empty)}</p>`}`),
  ].join('');
}
