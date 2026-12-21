// Forge side: the real Workspace adapter and the Kestrel demo loader. Everything runs asUser so it
// sees (and creates) exactly what the person clicking can; only the Gate reads asApp (gateWorkspace)
// and the watcher calls Involve and the demo reset make (addWatcher) run asApp.
import { asApp, asUser, getAppContext, route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { esc, type Area, type Brief, type DecisionRecord, type Issue, type Person, type TeamOwner, type Verdict, type Workspace } from './core';
import { demoPeople, kestrel, type DemoIssue } from './kestrel';

type Route = ReturnType<typeof route>;

async function call(product: 'jira' | 'confluence', path: Route, method = 'GET', body?: unknown, as: () => ReturnType<typeof asApp> = asUser): Promise<any> {
  const init = {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
  const res = product === 'jira' ? await as().requestJira(path, init) : await as().requestConfluence(path, init);
  // A DELETE of something already gone has done its job, so a second Reset demo data doesn't fail.
  if (res.status === 404 && (method === 'GET' || method === 'DELETE')) return null;
  if (!res.ok) throw new Error(`${method} ${path.value} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

const adfText = (node: any): string =>
  !node
    ? ''
    : node.type === 'text'
      ? node.text
      : node.type === 'hardBreak'
        ? '\n'
        : (node.content ?? []).map(adfText).join('') + (node.type === 'paragraph' || node.type === 'heading' ? '\n' : '');

const storageText = (html: string) =>
  html
    .replace(/<\/(p|h\d|li|tr|div)>|<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();

async function readEpic(key: string, as: () => ReturnType<typeof asApp> = asUser) {
  const issue = await call('jira', route`/rest/api/3/issue/${key}?fields=summary,description,issuetype`, 'GET', undefined, as);
  if (!issue) return null;
  // An epic is told by its hierarchy level (1), not its name: an admin can rename the issue type.
  // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-types/ (IssueTypeDetails.hierarchyLevel)
  const { hierarchyLevel, name } = issue.fields.issuetype;
  return { key: issue.key, type: hierarchyLevel === 1 ? 'Epic' : name, summary: issue.fields.summary, description: adfText(issue.fields.description).trim() };
}

// Terms are quoted and escaped here although core only sends letters and digits.
const textCql = (terms: string[]) => terms.map((t) => `text ~ "${t.replace(/[\\"]/g, '\\$&')}"`).join(' OR ');

async function pageSource(res: any, r: any) {
  const page = await call('confluence', route`/wiki/api/v2/pages/${r.content.id}?body-format=storage`);
  const link = `${res._links.base}${r.url}`;
  return { type: 'page' as const, id: String(page.id), title: page.title, link, text: storageText(page.body.storage.value), space: String(page.spaceId) };
}

export const forgeWorkspace: Workspace = {
  getEpic: (key) => readEpic(key),
  // ponytail: first 50 labelled pages, one body fetch each. Paginate + batch when a real site outgrows it.
  async decisionPages() {
    const res = await call('confluence', route`/wiki/rest/api/search?cql=${'type = page AND label = "decision"'}&limit=50`);
    return Promise.all(res.results.map((r: any) => pageSource(res, r)));
  },
  // CQL search (scope search:confluence), as the user so only pages they can open come back:
  // https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-search/#api-wiki-rest-api-search-get
  // `text ~` is a text match on title and body with simple stemming (CONTAINS). `label not in (...)` is
  // documented as one `!=` per value, and `!=` as `NOT label = ...`, so pages with no labels at all match:
  // https://developer.atlassian.com/cloud/confluence/cql-operators/ (NOT IN, NOT EQUALS)
  // Postmortems are the Incident lens's, never a possible decision.
  // Precedent's own pages are dropped: Decision Logs (ids in `log:<space>`) are records, and Context
  // Briefs (`brief:<epic>`) quote the epic and its decisions, so they would come back as their own suspicions.
  // ponytail: first 25 hits by relevance, one body fetch each; core keeps 10. Paginate when recall matters.
  async suspectedPages(terms) {
    const cql = `type = page AND label not in ("decision", "postmortem") AND (${textCql(terms)})`;
    // https://developer.atlassian.com/platform/forge/storage-reference/kvs-api-query/ (limit up to 100)
    // ponytail: first 100 logs and 100 briefs. Page through when a site has more.
    const mine = (prefix: string) => kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100).getMany<{ id: string }>();
    const [res, logs, briefs] = await Promise.all([call('confluence', route`/wiki/rest/api/search?cql=${cql}&limit=25`), mine('log:'), mine('brief:')]);
    const own = new Set([...logs.results, ...briefs.results].map((l) => l.value.id));
    return Promise.all(res.results.filter((r: any) => !own.has(String(r.content.id))).map((r: any) => pageSource(res, r)));
  },
  // Same search, as the user, on pages labelled `postmortem` only.
  // ponytail: first 25 hits by relevance, one body fetch each; core keeps 5. Paginate when recall matters.
  async postmortemPages(terms) {
    const res = await call('confluence', route`/wiki/rest/api/search?cql=${`type = page AND label = "postmortem" AND (${textCql(terms)})`}&limit=25`);
    return Promise.all(res.results.map((r: any) => pageSource(res, r)));
  },
  // Fails closed: any error hides the source rather than showing it. A record is as visible as the
  // Decision Log page that carries it.
  async canView(id) {
    if (!id.startsWith('DR-')) return call('confluence', route`/wiki/api/v2/pages/${id}`).then(Boolean, () => false);
    const record = (await forgeWorkspace.records()).find((r) => r.id === id);
    const log = record && (await kvs.get<{ id: string }>(`log:${record.space}`));
    return log ? forgeWorkspace.canView(log.id) : false;
  },
  // JQL enhanced search, run as the user so only issues they can browse come back:
  // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/#api-rest-api-3-search-jql-get
  // (bounded JQL required; maxResults default 50; scope read:jira-work). Terms are quoted and escaped
  // here although core only sends letters and digits.
  // ponytail: first page of 50, newest-updated first; core keeps 20 after dropping the epic's own children.
  async openIssues(terms) {
    const text = terms.map((t) => `text ~ "${t.replace(/[\\"]/g, '\\$&')}"`).join(' OR ');
    const query = new URLSearchParams({ jql: `(${text}) AND statusCategory != Done ORDER BY updated DESC`, fields: 'summary,description,status,project,assignee,parent', maxResults: '50' });
    const [{ issues }, { baseUrl }] = await Promise.all([call('jira', route`/rest/api/3/search/jql?${query}`), call('jira', route`/rest/api/3/serverInfo`)]);
    return issues.map(({ key, fields: f }: any): Issue => ({
      key,
      summary: f.summary,
      description: adfText(f.description).trim(),
      status: f.status.name,
      project: f.project.name,
      assignee: f.assignee?.displayName,
      parent: f.parent?.key,
      link: `${baseUrl}/browse/${key}`,
    }));
  },
  canViewIssue: (key) => call('jira', route`/rest/api/3/issue/${key}?fields=summary`).then(Boolean, () => false),
  // Deleted: written by the issue-deleted trigger (recordDeletedIssue), since a 404 can't tell deleted
  // from hidden. Done: read as the user, so an issue they can't open stays unknown (a 404 is null).
  // Status category keys are new, indeterminate and done.
  async issueGone(key) {
    if (await kvs.get(`deleted:${key}`)) return true;
    const issue = await call('jira', route`/rest/api/3/issue/${key}?fields=status`).catch(() => null);
    return issue?.fields.status.statusCategory.key === 'done';
  },
  // Plain KVS has no conditional write, but `set` with keyPolicy FAIL_IF_EXISTS only succeeds for one
  // caller, so a lock key serializes every change to one epic's verdict:
  // https://developer.atlassian.com/platform/forge/storage-reference/kvs-api/ (Change write conflict strategy).
  // Its 60 s TTL outlives any holder (actions stop at 55 s, UI calls at 25 s:
  // https://developer.atlassian.com/platform/forge/limits-invocation/), so a crash can't wedge the epic.
  // ponytail: ~10 s of 250 ms polling, then the caller is told to retry.
  async locked(epicKey, fn) {
    const lock = `lock:${epicKey}`;
    const me = `${Date.now()}-${Math.random()}`;
    for (let i = 0; ; i++) {
      try {
        await kvs.set(lock, me, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { unit: 'SECONDS', value: 60 } });
        break;
      } catch (e) {
        if (i === 40) throw new Error(`someone else is saving ${epicKey} right now; try again in a moment (${e})`);
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    try {
      return await fn();
    } finally {
      // Only our own lock: if it ever expired and someone else took it, theirs stays.
      if ((await kvs.get(lock)) === me) await kvs.delete(lock);
    }
  },
  getVerdict: async (epicKey) => (await kvs.get<Verdict>(`verdict:${epicKey}`)) ?? null,
  putVerdict: (verdict) => kvs.set(`verdict:${verdict.epicKey}`, verdict),
  // ponytail: one KVS key holds every record. Split per record when a site's log outgrows one value.
  records: async () => (await kvs.get<DecisionRecord[]>('records')) ?? [],
  putRecords: (records) => kvs.set('records', records),
  async writeDecisionLog(space, records) {
    const page = await ownPage(`log:${space}`, space, 'Decision Log', renderLog(records));
    await kvs.set(`log:${space}`, page);
    return page.link;
  },
  // The page is stored before the epic is linked, so a retry after a failed link rewrites the same page.
  // Remote issue link, as the user (scope write:jira-work; Browse projects and Link issues permissions):
  // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-remote-links/#api-rest-api-3-issue-issueidorkey-remotelink-post
  // A link with the same globalId is updated, not added again.
  async writeBrief(epicKey, space, title, value, at) {
    const brief = { ...(await ownPage(`brief:${epicKey}`, space, title, value)), at };
    await kvs.set(`brief:${epicKey}`, brief);
    await call('jira', route`/rest/api/3/issue/${epicKey}/remotelink`, 'POST', {
      globalId: briefLink(epicKey),
      application: { name: 'Precedent' },
      object: { title, url: brief.link, summary: `Precedent Context Brief, updated ${at.slice(0, 10)}` },
    });
    return brief;
  },
  brief: async (epicKey) => (await kvs.get<Brief>(`brief:${epicKey}`)) ?? null,
  // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-user-search/#api-rest-api-3-user-search-get
  // No match: an invented Kestrel person (a judge's site has none) falls back to whoever loaded the demo;
  // anyone else stays plain text in the comment.
  findAccount: async (name) => (await userByName(name)) ?? (demoPeople.has(name) ? await kvs.get<string>('demo:loader') : null) ?? null,
  // Mention node: https://developer.atlassian.com/cloud/jira/platform/apis/document/nodes/mention/
  async comment(epicKey, m, text) {
    const who = m.accountId ? { type: 'mention', attrs: { id: m.accountId, text: `@${m.name}` } } : { type: 'text', text: `@${m.name}` };
    await call('jira', route`/rest/api/3/issue/${epicKey}/comment`, 'POST', {
      body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [who, { type: 'text', text }] }] },
    });
  },
  gateEnabled: async (project) => Boolean(await kvs.get(`gate:${project}`)),
  // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-projects/#api-rest-api-3-project-search-get (expand=lead)
  // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-project-components/#api-rest-api-3-project-projectidorkey-components-get
  // (the cross-project GET /rest/api/3/component returns no lead, so it's one call per project). Scope read:jira-work.
  // ponytail: first 50 projects, one components call each. Paginate when a site has more.
  async areas() {
    const { values } = await call('jira', route`/rest/api/3/project/search?maxResults=50&expand=lead`);
    const per = await Promise.all(
      values.map(async (p: any): Promise<Area[]> => {
        const lead = p.lead && { accountId: p.lead.accountId, name: p.lead.displayName };
        const comps: any[] = (await call('jira', route`/rest/api/3/project/${p.key}/components`)) ?? [];
        const base = { project: p.key, projectId: String(p.id) };
        return [
          { kind: 'project', name: p.name, ...base, lead },
          ...comps.map((c): Area => ({ kind: 'component', name: c.name, ...base, lead: c.lead ? { accountId: c.lead.accountId, name: c.lead.displayName } : lead })),
        ];
      }),
    );
    return per.flat();
  },
  // Teamwork Graph curated queries, as the user (rows are permission-filtered for them):
  // https://developer.atlassian.com/platform/teamwork-graph/curated-queries/ (atlassianTeamsBySpace, atlassianTeamMembers)
  // https://developer.atlassian.com/platform/teamwork-graph/call-the-teamwork-graph-api/ (asUser().requestTeamworkGraph)
  // Scopes read:graph:project:jira, read:graph:team:atlassian, read:graph:user:atlassian
  // (https://developer.atlassian.com/platform/teamwork-graph/scopes/). A missing one returns empty, not an error.
  // The space ARI is ari:cloud:jira:{cloudId}:project/{projectId} (JiraSpace.id). Errors are logged for us,
  // not shown: the lead falls back to Jira either way.
  // ponytail: 5 teams per project, 25 members per team.
  async teamOwners(projectId) {
    try {
      const cloudId = getAppContext().installation?.contexts.find((c) => c.cloudId)?.cloudId;
      if (!cloudId) throw new Error('no cloudId in the app context');
      const teams = await graph(
        `query precedent_teamsBySpace($spaceAri: ID!) { atlassianTeamsBySpace(spaceAri: $spaceAri, first: 5) { edges { node { ... on AtlassianTeam { id displayName } } } } }`,
        { spaceAri: `ari:cloud:jira:${cloudId}:project/${projectId}` },
      );
      const owners: TeamOwner[] = [];
      for (const t of edges(teams.atlassianTeamsBySpace)) {
        const members = await graph(
          `query precedent_teamMembers($teamAri: ID!) { atlassianTeamMembers(teamAri: $teamAri, first: 25) { edges { node { ... on AtlassianUser { accountId name } } } } }`,
          { teamAri: t.id },
        );
        for (const m of edges(members.atlassianTeamMembers)) if (m.accountId) owners.push({ accountId: m.accountId, name: m.name ?? m.accountId, team: t.displayName ?? 'unnamed team' });
      }
      console.log(`Teamwork Graph: project ${projectId} -> ${owners.length} owner(s)`);
      return { owners };
    } catch (e) {
      console.error(`Teamwork Graph failed for project ${projectId}:`, e);
      return { owners: [], error: String(e) };
    }
  },
  // Reporter, assignee and watchers of the epic, and assignees of its children, as the user.
  // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-watchers/ (scope read:jira-work)
  // ponytail: first 100 children.
  async involved(epicKey) {
    const children = new URLSearchParams({ jql: `parent = ${epicKey}`, fields: 'assignee', maxResults: '100' });
    const [issue, watchers, kids] = await Promise.all([
      call('jira', route`/rest/api/3/issue/${epicKey}?fields=reporter,assignee`),
      call('jira', route`/rest/api/3/issue/${epicKey}/watchers`),
      call('jira', route`/rest/api/3/search/jql?${children}`),
    ]);
    return [issue?.fields.reporter, issue?.fields.assignee, ...(watchers?.watchers ?? []), ...(kids?.issues ?? []).map((i: any) => i.fields.assignee)]
      .filter(Boolean)
      .map((u: any) => u.accountId);
  },
  // POST /rest/api/3/issue/{key}/watchers with the account id as a JSON string (scope write:jira-work).
  // asApp: adding someone else needs Manage watchers, which the Default software scheme gives only to
  // project Administrators and to atlassian-addons-project-access (the app user). resolveConflict has
  // already read the epic asUser, and the owner comes from the stored verdict, not the caller.
  // Remembered so Reset demo data takes off only the watchers Precedent added.
  async addWatcher(epicKey, accountId) {
    await call('jira', route`/rest/api/3/issue/${epicKey}/watchers`, 'POST', accountId, asApp);
    const added = (await kvs.get<string[]>(`watched:${epicKey}`)) ?? [];
    if (!added.includes(accountId)) await kvs.set(`watched:${epicKey}`, [...added, accountId]);
  },
};

const briefLink = (epicKey: string) => `precedent-brief=${epicKey}`;

// Only a page Precedent made itself (its id is kept under `key`) is ever rewritten, and it keeps its
// title. A team's own page that happens to have the title is left alone; Precedent's gets a longer one.
// Created asUser with no parent and not private: https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-pages-post
async function ownPage(key: string, space: string, title: string, value: string) {
  const own = await kvs.get<{ id: string }>(key);
  const mine = own && (await call('confluence', route`/wiki/api/v2/pages/${own.id}`));
  let page;
  if (mine?.status === 'current') page = await updatePage(mine.id, mine.title, value);
  else {
    const query = new URLSearchParams({ 'space-id': space, title });
    const taken = (await call('confluence', route`/wiki/api/v2/pages?${query}`)).results.length > 0;
    page = await call('confluence', route`/wiki/api/v2/pages`, 'POST', { spaceId: space, status: 'current', title: taken ? `${title} (Precedent)` : title, body: { representation: 'storage', value } });
  }
  return { id: String(page.id), link: `${page._links.base}${page._links.webui}` };
}

async function userByName(name: string): Promise<string | undefined> {
  const users: any[] = (await call('jira', route`/rest/api/3/user/search?query=${name}`)) ?? [];
  return users.find((u) => u.accountType === 'atlassian' && u.active && u.displayName.toLowerCase() === name.toLowerCase())?.accountId;
}

const edges = (connection: any): any[] => (connection?.edges ?? []).map((e: any) => e.node).filter(Boolean);

async function graph(query: string, variables: Record<string, string>) {
  const res = await asUser().requestTeamworkGraph(query, variables);
  const json = await res.json();
  if (!res.ok || json.errors?.length) throw new Error(`Teamwork Graph ${res.status}: ${JSON.stringify(json.errors ?? json).slice(0, 500)}`);
  return json.data;
}

// The validator runs with no user session to act as (the Forge validator tutorial reads asApp;
// asUser there needs offline impersonation). gateCheck only uses the epic's text and type, and
// returns counts, never decision content.
// https://developer.atlassian.com/platform/forge/check-jira-issues-assigned-using-workflow-validator/
export const gateWorkspace: Workspace = { ...forgeWorkspace, getEpic: (key) => readEpic(key, asApp) };

// ponytail: first 50 projects. Paginate when a site has more.
export async function gateProjects() {
  const { values } = await call('jira', route`/rest/api/3/project/search?maxResults=50&orderBy=key`);
  return Promise.all(values.map(async (p: any) => ({ key: p.key, name: p.name, on: await forgeWorkspace.gateEnabled(p.key) })));
}
// trigger on avi:jira:deleted:issue (scope read:jira-work):
// https://developer.atlassian.com/platform/forge/events-reference/jira/ (Issue deleted). Events can
// take up to 3 minutes to arrive, so a re-grill right after a delete may still keep the conflict.
export const recordDeletedIssue = (event: { issue: { key: string } }) => kvs.set(`deleted:${event.issue.key}`, true);

// One click on the admin page: put the Precedent gate validator on the transitions into "In Progress"
// of the workflow a project's epics use, as the admin who clicked (scope manage:jira-configuration, no new one).
// Only a workflow used by this project alone, and only after the validation endpoint passes the exact
// payload; anything else returns why, and the page shows the manual steps.
// https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-workflows/ (bulk get, validate update, bulk update)
// https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-workflows/#api-rest-api-3-workflow-workflowid-projectusages-get
// Forge rule shape (ruleKey forge:expression-validator, key = extension ARI): GET /rest/api/3/workflows/capabilities.
export async function addGate(projectKey: string): Promise<{ ok: boolean; message: string }> {
  const no = (message: string) => ({ ok: false, message });
  const project = await call('jira', route`/rest/api/3/project/${projectKey}`);
  const epic = project?.issueTypes?.find((t: any) => t.hierarchyLevel === 1);
  if (!epic) return no(`${projectKey} has no epic issue type.`);
  const { workflows, statuses } = await call('jira', route`/rest/api/3/workflows`, 'POST', { projectAndIssueTypes: [{ projectId: String(project.id), issueTypeId: String(epic.id) }] });
  const wf = workflows?.[0];
  if (!wf) return no(`Could not find the workflow ${projectKey}'s epics use.`);
  const usage = await call('jira', route`/rest/api/3/workflow/${wf.id}/projectUsages`);
  const projects = (usage?.projects?.values ?? []).map((p: any) => String(p.id));
  if (projects.length !== 1 || projects[0] !== String(project.id) || usage?.projects?.nextPageToken)
    return no(`The workflow "${wf.name}" is shared with other projects, so Precedent won't change it for you.`);
  const inProgress = new Set(statuses.filter((st: any) => st.name?.toLowerCase() === 'in progress').map((st: any) => st.statusReference));
  const targets = wf.transitions.filter((t: any) => inProgress.has(t.toStatusReference) && t.type !== 'INITIAL');
  if (!targets.length) return no(`The workflow "${wf.name}" has no transition into In Progress.`);
  const { appAri, environmentAri } = getAppContext();
  const key = `ari:cloud:ecosystem::extension/${appAri.appId}/${environmentAri.environmentId}/static/precedent-gate`;
  const isGate = (r: any) => String(r.parameters?.key ?? '').endsWith('/static/precedent-gate');
  for (const t of targets) console.log(`Validators on ${wf.name} / ${t.name}:`, JSON.stringify(t.validators ?? []));
  const todo = targets.filter((t: any) => !(t.validators ?? []).some(isGate));
  if (!todo.length) return { ok: true, message: `The gate is already on "${wf.name}".` };
  // Same shape as the gate added by hand in the workflow editor (read back from KMOB on the dev site).
  const gate = { ruleKey: 'forge:expression-validator', parameters: { key, config: '' } };
  const payload = {
    statuses: statuses.map(({ id, name, statusCategory, statusReference, description }: any) => ({ id, name, statusCategory, statusReference, description })),
    workflows: [
      {
        id: wf.id,
        version: wf.version,
        startPointLayout: wf.startPointLayout,
        loopedTransitionContainerLayout: wf.loopedTransitionContainerLayout,
        statuses: wf.statuses.map(({ statusReference, layout, properties, approvalConfiguration }: any) => ({ statusReference, layout, properties: properties ?? {}, approvalConfiguration })),
        transitions: wf.transitions.map((t: any) => (todo.includes(t) ? { ...t, validators: [...(t.validators ?? []), gate] } : t)),
      },
    ],
  };
  const check = await call('jira', route`/rest/api/3/workflows/update/validation`, 'POST', { payload, validationOptions: { levels: ['ERROR'] } });
  const errors = (check?.errors ?? []).filter((e: any) => e.level !== 'WARNING');
  if (errors.length) {
    console.error('Gate validation failed:', JSON.stringify(errors));
    return no(`Jira's check refused the change: ${errors.map((e: any) => e.message).join('; ')}`);
  }
  await call('jira', route`/rest/api/3/workflows/update`, 'POST', payload);
  await setGate(projectKey, true);
  return { ok: true, message: `Added the Precedent gate to "${wf.name}" (${todo.map((t: any) => t.name).join(', ')}) and turned the gate on for ${projectKey}.` };
}

export const setGate =(project: string, on: boolean) => (on ? kvs.set(`gate:${project}`, true) : kvs.delete(`gate:${project}`));

// https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-pages-id-put: version = current + 1.
async function updatePage(id: string, title: string, value: string) {
  const { version } = await call('confluence', route`/wiki/api/v2/pages/${id}`);
  return call('confluence', route`/wiki/api/v2/pages/${id}`, 'PUT', { id, status: 'current', title, body: { representation: 'storage', value }, version: { number: version.number + 1 } });
}

export async function currentUser(): Promise<Person> {
  const me = await call('jira', route`/rest/api/3/myself`);
  return { accountId: me.accountId, name: me.displayName };
}

const a = (l: { title: string; link: string }) => `<a href="${esc(l.link)}">${esc(l.title)}</a>`;

// A page that was superseded has no record of its own, so it gets a row next to its successor.
// Records point at each other by id: storage-format anchors aren't documented for the v2 API.
function renderLog(records: DecisionRecord[]) {
  const td = (...cells: string[]) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
  const rows = records.flatMap((r) => [
    td(
      `<strong>${esc(r.title)}</strong>`,
      esc(r.statement),
      esc(r.rationale),
      esc(r.owner.name),
      esc(r.decidedAt),
      esc(r.source),
      (r.status === 'active' ? 'Active' : `Superseded by ${esc(r.supersededBy ?? '')}`) + (r.supersedes ? `<br/>Supersedes ${r.supersedes.id.startsWith('DR-') ? esc(r.supersedes.title) : a(r.supersedes)}` : ''),
    ),
    ...(r.supersedes && !r.supersedes.id.startsWith('DR-') ? [td(a(r.supersedes), 'See the page.', '', '', '', 'Confluence page', `Superseded by ${esc(r.id)}`)] : []),
  ]);
  return [
    '<p>Every decision Precedent has recorded in this space. Maintained by Precedent; edits here are overwritten.</p>',
    '<table><tbody>',
    td(...['Decision', 'Statement', 'Rationale', 'Owner', 'Decided', 'Source', 'Status'].map((h) => `<strong>${h}</strong>`)),
    ...rows,
    '</tbody></table>',
    ...(records.length ? [] : ['<p>No decisions recorded yet.</p>']),
  ].join('');
}
const adf = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

const STEPS = ['confluence', ...kestrel.projects.map((p) => p.key)];

// One step per invocation keeps each resolver call well inside the function timeout.
export async function loadDemoStep(step: number) {
  const name = STEPS[step];
  const log = name === 'confluence' ? await loadConfluence() : await loadProject(name);
  return { log, next: step + 1 < STEPS.length ? step + 1 : null };
}

// Clears only Precedent's own demo data: verdicts, added watchers and override comments of kestrel-demo issues, the Decision Records of
// the Kestrel space, and the rows of the Decision Log page Precedent wrote there. The page itself
// stays (emptied) and `log:<spaceId>` keeps pointing at it, so the next override updates it.
// Kestrel's pages and issues stay as they are; nothing outside the demo is touched.
export async function resetDemo() {
  const log: string[] = [];
  const jql = new URLSearchParams({ jql: 'labels = kestrel-demo', fields: 'summary', maxResults: '100' });
  for (const { key } of (await call('jira', route`/rest/api/3/search/jql?${jql}`)).issues) {
    // Watchers Involve added; anyone who watched the epic on their own stays.
    for (const accountId of (await kvs.get<string[]>(`watched:${key}`)) ?? []) {
      await call('jira', route`/rest/api/3/issue/${key}/watchers?accountId=${accountId}`, 'DELETE', undefined, asApp);
      log.push(`Removed the watcher Precedent added to ${key}`);
    }
    await kvs.delete(`watched:${key}`);
    // The comments an override posted, found by the sentence core writes (`overrode a past decision on
    // <key>` ... `in the Decision Log`), or the epic would tell the next demo's ending. asApp, like the
    // watchers: the comment's author is whoever overrode, not necessarily the person resetting.
    // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-comments/
    // ponytail: first 100 comments, matched on Precedent's wording; store comment ids if that ever misfires.
    const { comments } = (await call('jira', route`/rest/api/3/issue/${key}/comment?maxResults=100`)) ?? { comments: [] };
    for (const c of comments) {
      const text = adfText(c.body);
      if (!text.includes(`overrode a past decision on ${key}.`) || !text.includes('in the Decision Log')) continue;
      await call('jira', route`/rest/api/3/issue/${key}/comment/${c.id}`, 'DELETE', undefined, asApp);
      log.push(`Removed Precedent's override comment on ${key}`);
    }
    // The brief page stays (the next Generate rewrites it); only the epic's link to it goes.
    // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-remote-links/#api-rest-api-3-issue-issueidorkey-remotelink-delete
    if (await kvs.get(`brief:${key}`)) {
      await call('jira', route`/rest/api/3/issue/${key}/remotelink?globalId=${briefLink(key)}`, 'DELETE');
      log.push(`Removed ${key}'s link to its Context Brief`);
    }
    if (!(await kvs.get(`verdict:${key}`))) continue;
    await kvs.delete(`verdict:${key}`);
    log.push(`Cleared the verdict of ${key}`);
  }
  const spaceId = await findSpaceId(kestrel.space.key);
  if (spaceId) {
    const records = await forgeWorkspace.records();
    const keep = records.filter((r) => r.space !== spaceId);
    if (keep.length < records.length) {
      await forgeWorkspace.putRecords(keep);
      log.push(`Removed ${records.length - keep.length} Decision Record(s): ${records.filter((r) => r.space === spaceId).map((r) => r.id).join(', ')}`);
    }
    if (await kvs.get(`log:${spaceId}`)) {
      await forgeWorkspace.writeDecisionLog(spaceId, []);
      log.push(`Emptied the ${kestrel.space.key} Decision Log page`);
    }
  }
  return log.length ? log : ['Nothing to reset'];
}

async function findSpaceId(key: string): Promise<string | undefined> {
  return (await call('confluence', route`/wiki/api/v2/spaces?keys=${key}`)).results[0]?.id;
}

async function loadConfluence() {
  const { space, pages } = kestrel;
  const log: string[] = [];
  // Kestrel owners like "Kuldeep Takhi" may not exist on the site; their mentions then go to whoever loaded the demo.
  await kvs.set('demo:loader', (await currentUser()).accountId);
  let spaceId = await findSpaceId(space.key);
  if (!spaceId) {
    await call('confluence', route`/wiki/rest/api/space`, 'POST', { key: space.key, name: space.name });
    spaceId = await findSpaceId(space.key);
    log.push(`Created space ${space.name} (${space.key})`);
  }
  if (!spaceId) throw new Error(`Space ${space.key} not found after create`);
  await Promise.all(
    pages.map(async (p) => {
      const query = new URLSearchParams({ 'space-id': spaceId, title: p.title });
      // An existing page may be left from a run that failed before labelling it, so labels are checked either way.
      let page = (await call('confluence', route`/wiki/api/v2/pages?${query}`)).results[0];
      const have: string[] = page ? (await call('confluence', route`/wiki/api/v2/pages/${page.id}/labels`)).results.map((l: any) => l.name) : [];
      const created = !page;
      const value = p.body.map((l) => `<p>${esc(l)}</p>`).join('');
      if (created) page = await call('confluence', route`/wiki/api/v2/pages`, 'POST', { spaceId, status: 'current', title: p.title, body: { representation: 'storage', value } });
      // Demo text changes (e.g. a renamed owner) reach pages that already exist. Compared as plain
      // text, so Confluence's own storage-format normalisation never triggers a rewrite.
      else {
        const current = await call('confluence', route`/wiki/api/v2/pages/${page.id}?body-format=storage`);
        if (storageText(current.body.storage.value) !== storageText(value)) {
          await updatePage(page.id, p.title, value);
          log.push(`Updated "${p.title}"`);
        }
      }
      const missing = p.labels.filter((name) => !have.includes(name));
      if (missing.length)
        await call('confluence', route`/wiki/rest/api/content/${page.id}/label`, 'POST', missing.map((name) => ({ prefix: 'global', name })));
      if (created) log.push(`Created page "${p.title}"`);
      else if (missing.length) log.push(`Labelled "${p.title}": ${missing.join(', ')}`);
    }),
  );
  return log.length ? log : ['Confluence: everything already present'];
}

async function loadProject(key: string) {
  const def = kestrel.projects.find((p) => p.key === key)!;
  const log: string[] = [];
  let project = await call('jira', route`/rest/api/3/project/${key}`);
  if (!project) {
    const me = await call('jira', route`/rest/api/3/myself`);
    await call('jira', route`/rest/api/3/project`, 'POST', {
      key,
      name: def.name,
      projectTypeKey: 'software',
      projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-scrum-classic',
      leadAccountId: me.accountId,
    });
    project = await call('jira', route`/rest/api/3/project/${key}`);
    log.push(`Created project ${def.name} (${key})`);
  }
  // Never write demo issues into someone else's project that happens to share the key.
  if (project.name !== def.name) throw new Error(`Project key ${key} is already used by "${project.name}"`);
  // The lead is set only when the site has that person (scope manage:jira-project):
  // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-project-components/
  for (const { lead, ...c } of kestrel.components.filter((c) => c.project === key)) {
    const leadAccountId = await userByName(lead);
    const found = project.components.find((x: any) => x.name === c.name);
    if (!found) {
      await call('jira', route`/rest/api/3/component`, 'POST', { ...c, ...(leadAccountId && { leadAccountId }) });
      log.push(`Created component ${c.name}${leadAccountId ? ` led by ${lead}` : ''}`);
      continue;
    }
    const current = await call('jira', route`/rest/api/3/component/${found.id}`);
    if (current.description !== c.description || (leadAccountId && current.lead?.accountId !== leadAccountId)) {
      await call('jira', route`/rest/api/3/component/${found.id}`, 'PUT', { description: c.description, ...(leadAccountId && { leadAccountId }) });
      log.push(`Updated component ${c.name}${leadAccountId ? ` (lead ${lead})` : ''}`);
    }
  }
  const typeId = (name: string) => {
    const t = project.issueTypes.find((t: any) => t.name === name);
    if (!t) throw new Error(`Project ${key} has no issue type ${name}`);
    return t.id;
  };
  const jql = new URLSearchParams({ jql: `project = ${key} AND labels = kestrel-demo`, fields: 'summary,status,description' });
  const existing = (await call('jira', route`/rest/api/3/search/jql?${jql}`)).issues;
  for (const issue of kestrel.issues.filter((i) => i.project === key)) {
    // An existing issue may be left from a run that failed before moving it, so its status is checked too.
    const found = existing.find((e: any) => e.fields.summary === issue.summary);
    if (found) {
      // Demo text changes reach issues that already exist, compared as plain text like the pages.
      if (adfText(found.fields.description).trim() !== issue.description) {
        await call('jira', route`/rest/api/3/issue/${found.key}`, 'PUT', { fields: { description: adf(issue.description) } });
        log.push(`Updated the description of ${found.key}`);
      }
      if (found.fields.status.name !== issue.status) {
        await moveTo(found.key, issue);
        log.push(`Moved ${found.key} to ${issue.status}`);
      }
      continue;
    }
    const created = await call('jira', route`/rest/api/3/issue`, 'POST', {
      fields: {
        project: { key },
        issuetype: { id: typeId(issue.type) },
        summary: issue.summary,
        description: adf(issue.description),
        labels: ['kestrel-demo'],
      },
    });
    // A new issue starts in To Do, which usually has no transition to itself.
    if (issue.status !== 'To Do') await moveTo(created.key, issue);
    log.push(`Created ${created.key}: ${issue.summary}`);
  }
  return log.length ? log : [`Jira ${key}: everything already present`];
}

async function moveTo(issueKey: string, issue: DemoIssue) {
  const { transitions } = await call('jira', route`/rest/api/3/issue/${issueKey}/transitions`);
  const t = transitions.find((t: any) => t.to.name === issue.status);
  if (!t) throw new Error(`No transition to "${issue.status}" on ${issueKey}`);
  await call('jira', route`/rest/api/3/issue/${issueKey}/transitions`, 'POST', { transition: { id: t.id } });
}
