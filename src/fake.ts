import type { Brief, DecisionRecord, Issue, Person, Source, TeamOwner, Verdict, Workspace } from './core';
import type { DemoComponent, DemoIssue, DemoPage } from './kestrel';

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u);

// Keys are assigned per project in seed order, the way Jira would: KMOB-1, KAPI-1.
// `users` maps display names to account ids, standing in for Jira user search.
// Owner data is set by the test: `leads` (project key -> lead), `teams` (project key -> what Teamwork
// Graph returns; unset is the silent empty answer), `people` (epic key -> reporter, assignee, children's
// assignees) and `watchers` (epic key -> watchers, which Involve adds to).
export function fakeWorkspace(seed: { pages: DemoPage[]; issues: (DemoIssue & { parent?: string })[]; components?: DemoComponent[] }, users: Record<string, string> = {}) {
  const verdicts = new Map<string, Verdict>();
  let records: DecisionRecord[] = [];
  const comments: { epicKey: string; mention: { accountId: string | null; name: string }; text: string }[] = [];
  const logs = new Map<string, DecisionRecord[]>();
  const counts: Record<string, number> = {};
  const gates = new Set<string>();
  const deleted = new Set<string>();
  const queues = new Map<string, Promise<unknown>>();
  const leads = new Map<string, Person>();
  const teams = new Map<string, { owners: TeamOwner[]; error?: string }>();
  const people = new Map<string, string[]>();
  const watchers = new Map<string, string[]>();
  // Brief pages by id (their storage format) and the epic -> page record, which stands in for the epic's link.
  const briefPages = new Map<string, { space: string; title: string; storage: string }>();
  const briefs = new Map<string, Brief>();
  const person = (name: string): Person => ({ accountId: users[name] ?? name, name });
  const epics = seed.issues.map((i) => {
    counts[i.project] = (counts[i.project] ?? 0) + 1;
    return { ...i, key: `${i.project}-${counts[i.project]}` };
  });
  const pages = (want: (labels: string[]) => boolean): Source[] =>
    seed.pages.flatMap((p, i) =>
      want(p.labels) ? [{ type: 'page' as const, id: String(i + 1), title: p.title, link: `https://kestrel.example/wiki/pages/${i + 1}`, text: p.body.join('\n'), space: 'KDEC' }] : [],
    );
  // Stands in for `text ~ term OR ...`: whole words, no stemming.
  const about = (terms: string[]) => (p: Source) => words(`${p.title} ${p.text}`).some((w) => terms.includes(w));
  const ws: Workspace = {
    getEpic: async (key) => {
      const e = epics.find((e) => e.key === key);
      return e ? { key: e.key, type: e.type, summary: e.summary, description: e.description } : null;
    },
    decisionPages: async () => pages((l) => l.includes('decision')),
    suspectedPages: async (terms) => pages((l) => !l.includes('decision') && !l.includes('postmortem')).filter(about(terms)),
    postmortemPages: async (terms) => pages((l) => l.includes('postmortem')).filter(about(terms)),
    canView: async (id) => pages(() => true).some((p) => p.id === id) || records.some((r) => r.id === id),
    // Stands in for `text ~ term OR ...` with statusCategory != Done: whole words, no stemming.
    openIssues: async (terms) =>
      epics
        .filter((e) => e.status !== 'Done' && words(`${e.summary} ${e.description}`).some((w) => terms.includes(w)))
        .map((e): Issue => ({ key: e.key, summary: e.summary, description: e.description, status: e.status, project: e.project, parent: e.parent, link: `https://kestrel.example/browse/${e.key}` })),
    canViewIssue: async (key) => epics.some((e) => e.key === key),
    issueGone: async (key) => deleted.has(key) || epics.some((e) => e.key === key && e.status === 'Done'),
    // One queue per epic: each fn starts once the one before it has finished.
    locked: (epicKey, fn) => {
      const run = (queues.get(epicKey) ?? Promise.resolve()).then(fn);
      queues.set(epicKey, run.catch(() => undefined));
      return run;
    },
    getVerdict: async (epicKey) => verdicts.get(epicKey) ?? null,
    putVerdict: async (v) => void verdicts.set(v.epicKey, v),
    records: async () => records,
    putRecords: async (r) => void (records = r),
    writeDecisionLog: async (space, r) => (logs.set(space, r), `https://kestrel.example/wiki/${space}/decision-log`),
    findAccount: async (name) => users[name] ?? null,
    comment: async (epicKey, mention, text) => void comments.push({ epicKey, mention, text }),
    gateEnabled: async (project) => gates.has(project),
    // Project ids are the keys here. A component without its own lead falls back to its project's.
    areas: async () => [
      ...(seed.components ?? []).map((c) => ({ kind: 'component' as const, name: c.name, project: c.project, projectId: c.project, lead: c.lead ? person(c.lead) : leads.get(c.project) })),
      ...[...new Set(epics.map((e) => e.project))].map((p) => ({ kind: 'project' as const, name: p, project: p, projectId: p, lead: leads.get(p) })),
    ],
    teamOwners: async (projectId) => teams.get(projectId) ?? { owners: [] },
    involved: async (key) => [...(people.get(key) ?? []), ...(watchers.get(key) ?? [])],
    addWatcher: async (key, accountId) => void watchers.set(key, [...(watchers.get(key) ?? []), accountId]),
    writeBrief: async (epicKey, space, title, storage, at) => {
      const id = briefs.get(epicKey)?.id ?? `brief-${briefPages.size + 1}`;
      briefPages.set(id, { space, title, storage });
      const brief = { id, link: `https://kestrel.example/wiki/pages/${id}`, at };
      briefs.set(epicKey, brief);
      return brief;
    },
    brief: async (epicKey) => briefs.get(epicKey) ?? null,
  };
  // Deleting an issue in Jira: it's gone, and the app's issue-deleted trigger records it.
  const deleteIssue = (key: string) => {
    epics.splice(epics.findIndex((e) => e.key === key), 1);
    deleted.add(key);
  };
  return Object.assign(ws, { comments, logs, gates, epics, deleteIssue, leads, teams, people, watchers, briefPages });
}
