// One Custom UI bundle for both modules; the module key decides which view renders.
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke, router, rovo, view } from '@forge/bridge';
import type { Brief, Conflict, Verdict } from '../src/core';

const card: React.CSSProperties = { border: '1px solid #dcdfe4', borderLeft: '4px solid #c9372c', borderRadius: 4, padding: '8px 12px', margin: '8px 0' };
const muted: React.CSSProperties = { color: '#626f86', fontSize: 12 };

function Panel({ issueKey }: { issueKey: string }) {
  const [verdict, setVerdict] = useState<Verdict | null | undefined>(undefined);
  const [note, setNote] = useState('');
  const [resolving, setResolving] = useState(false);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [blocked, setBlocked] = useState('');
  const [building, setBuilding] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  const load = () =>
    invoke('getVerdict').then((r) => {
      const { verdict, brief, blocked, grillingSince } = r as { verdict: Verdict | null; brief: Brief | null; blocked: string; grillingSince: number };
      setVerdict(verdict);
      setBrief(brief);
      setBlocked(blocked);
      return { verdict, grillingSince };
    });
  // Poll every 5s, until 5 minutes after the grill started, for a verdict newer than `before`.
  function watch(before: string | undefined, since: number) {
    clearInterval(timer.current);
    timer.current = setInterval(async () => {
      const r = await load().catch(() => null);
      const fresh = r?.verdict && r.verdict.createdAt !== before;
      if (fresh) setNote('');
      if (fresh || Date.now() - since > 5 * 60_000) clearInterval(timer.current);
    }, 5000);
  }
  useEffect(() => {
    load()
      .then(({ verdict, grillingSince }) => {
        // A grill started in the last 5 minutes with no verdict since: the panel was reloaded mid-grill.
        const pending = Date.now() - grillingSince < 5 * 60_000 && (!verdict || Date.parse(verdict.createdAt) < grillingSince);
        if (pending) {
          setNote('Grilling in Rovo chat… when Rovo asks you to review “Save verdict”, click Confirm. The scorecard then appears here.');
          watch(verdict?.createdAt, grillingSince);
        }
      })
      .catch((e) => setNote(`Could not load the verdict: ${e}`));
    return () => clearInterval(timer.current);
  }, []);

  async function grill() {
    // isEnabled() can say true while Rovo is off, and open() can then fail silently
    // (https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/ returns Promise<void>),
    // so the manual way in is shown on failure and alongside the progress note.
    const manual = `Open Rovo chat yourself, choose Precedent with “Change agent”, and type “Grill ${issueKey}”.`;
    const unavailable = `Rovo is unavailable here, so Precedent cannot run a grill. Ask a site admin to turn Rovo on. If it is on: ${manual}`;
    try {
      if (!(await rovo.isEnabled())) return setNote(unavailable);
      await rovo.open({ type: 'forge', agentName: 'Precedent', agentKey: 'precedent-agent', prompt: `Grill ${issueKey}` });
    } catch {
      return setNote(unavailable);
    }
    setNote(`Grilling in Rovo chat… when Rovo asks you to review “Save verdict”, click Confirm. The scorecard then appears here. Rovo chat didn't open? ${manual}`);
    await invoke('grillStarted').catch(() => undefined);
    watch(verdict?.createdAt, Date.now());
  }

  // One resolution at a time per panel: each one rewrites the whole stored verdict.
  async function resolve(conflictId: string, resolution: How, reason?: string) {
    setResolving(true);
    try {
      const r = (await invoke('resolveConflict', { conflictId, resolution, reason })) as { ok: boolean; errors?: string[]; warning?: string };
      setNote(r.ok ? (r.warning ?? '') : `Could not resolve: ${r.errors!.join('; ')}`);
      return r.ok;
    } catch (e) {
      // The call itself failed (for example no permission to write the Decision Log).
      setNote(`Could not resolve: ${e}`);
      return false;
    } finally {
      // Reload either way: part of it may have been saved before the failure.
      await load().catch(() => undefined);
      setResolving(false);
    }
  }

  async function generate() {
    setBuilding(true);
    try {
      const r = (await invoke('buildBrief')) as { ok: boolean; errors?: string[] };
      setNote(r.ok ? '' : `Could not build the Context Brief: ${r.errors!.join('; ')}`);
    } catch (e) {
      setNote(`Could not build the Context Brief: ${e}`);
    } finally {
      await load().catch(() => undefined);
      setBuilding(false);
    }
  }

  if (verdict === undefined && !note) return <p>Loading…</p>;
  // A brief made before the latest grill is about an older verdict, so it isn't offered as this one's.
  const current = brief && verdict && brief.at >= verdict.createdAt ? brief : null;
  const n = verdict?.conflicts.filter((c) => c.status === 'open').length ?? 0;
  const u = verdict?.conflicts.filter((c) => c.status === 'updated').length ?? 0;
  const carried = verdict?.conflicts.filter((c) => c.status !== 'open' && c.status !== 'fixed').length ?? 0;
  const total = verdict?.conflicts.length ?? 0;
  const regrill = () => grill();
  const s = verdict?.scanned;
  const parts = s && [
    `${s.decisionPages} decision page${s.decisionPages === 1 ? '' : 's'}`,
    ...(s.decisionRecords ? [`${s.decisionRecords} Precedent record${s.decisionRecords === 1 ? '' : 's'}`] : []),
    ...(s.suspectedPages ? [`${s.suspectedPages} other page${s.suspectedPages === 1 ? '' : 's'} on this topic`] : []),
    ...(s.openIssues !== undefined ? [`${s.openIssues} open issue${s.openIssues === 1 ? '' : 's'}`] : []),
    ...(s.owners !== undefined ? [`${s.owners} owner${s.owners === 1 ? '' : 's'}`] : []),
    ...(s.postmortems !== undefined ? [`${s.postmortems} postmortem${s.postmortems === 1 ? '' : 's'}`] : []),
  ];
  const scanned =
    parts && `Scanned ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]}${s.ownersFrom ? ` (owners from ${s.ownersFrom})` : ''}`;
  return (
    <div style={{ font: '14px/1.5 system-ui, sans-serif', color: '#172b4d', paddingBottom: 16 }}>
      {verdict ? (
        <>
          {verdict.stale && (
            <div role="alert" style={{ background: '#fff7d6', border: '1px solid #f5cd47', borderRadius: 4, padding: '8px 12px', marginBottom: 8 }}>
              This epic changed since it was grilled. Re-grill it; your {carried} resolution{carried === 1 ? ' carries' : 's carry'} over.{' '}
              <button onClick={regrill}>Re-grill</button>
            </div>
          )}
          <h3 style={{ margin: '0 0 2px', color: n || u ? '#ae2e24' : '#216e4e' }}>
            {n ? `${n} conflict${n === 1 ? '' : 's'} to resolve` : u ? `${u} update${u === 1 ? '' : 's'} waiting for a re-grill` : total ? 'All conflicts resolved' : 'Ready to build'}
          </h3>
          <div style={muted}>
            {total ? scanned : `${scanned} → no conflicts. Checked and clear.`} · grilled {new Date(verdict.createdAt).toLocaleString()}
          </div>
          {verdict.conflicts.map((c) =>
            c.restricted ? (
              <div key={c.id} style={card}>
                <strong>{c.lens === 'duplicate' ? "Overlaps an issue you don't have access to." : c.lens === 'incident' ? "Risks repeating an incident whose postmortem you don't have access to." : "Conflicts with a decision you don't have access to."}</strong>
                <div style={muted}>{c.lens === 'decision' ? "Ask the decision's owner, or whoever grilled this epic, to review it." : 'Ask whoever grilled this epic to review it.'}</div>
              </div>
            ) : c.resolution ? (
              <details key={c.id} style={{ ...card, borderLeftColor: '#216e4e' }}>
                <summary>
                  <b>{resolvedTitle(c)}</b> by {c.resolution.by.name} · {new Date(c.resolution.at).toLocaleString()}
                  {(c.lens === 'decision' || c.lens === 'incident') && ` · ${c.evidence[0]?.title}`}
                  {c.status === 'updated' && <div style={muted}>Edit the epic, then re-grill: the grill closes it as fixed or reopens it.</div>}
                  {c.resolution.reason && <div style={muted}>Reason: {c.resolution.reason}{c.resolution.record && ` · new decision ${c.resolution.record}`}</div>}
                </summary>
                <ConflictBody c={c} />
              </details>
            ) : c.tier === 'suspected' ? (
              <div key={c.id} style={{ ...card, borderLeftColor: '#e2b203' }}>
                <div style={{ fontWeight: 600, color: '#7f5f01' }}>Possible earlier decision — confirm?</div>
                <ConflictBody c={c} />
                <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                  <button disabled={!!verdict.stale || resolving} onClick={() => resolve(c.id, 'confirm')} title="It is a decision: record it in the Decision Log as trusted, then resolve the conflict">Confirm</button>
                  <button disabled={!!verdict.stale || resolving} onClick={() => resolve(c.id, 'dismiss')} title="Not a decision: stop raising it for this epic">Dismiss</button>
                </div>
                <div style={muted}>Why, date and owner above are the agent's reading of the page, not checked: read the page before confirming. If you confirm, you become the owner of the new Decision Record.</div>
              </div>
            ) : (
              <div key={c.id} style={card}>
                <ConflictBody c={c} />
                <Resolve lens={c.lens} disabled={!!verdict.stale || resolving} onResolve={(how, reason) => resolve(c.id, how, reason)} />
              </div>
            ),
          )}
        </>
      ) : (
        <p style={{ margin: '0 0 8px' }}>This epic has not been grilled yet.</p>
      )}
      {verdict && (
        <div style={{ marginTop: 12, paddingTop: 8, borderTop: '1px solid #dcdfe4' }}>
          <button disabled={!!blocked || building || resolving} onClick={generate} title="A Confluence page linked from this epic: decided, overridden, related work, people and risks">
            {building ? 'Generating…' : current ? 'Regenerate Context Brief' : 'Generate Context Brief'}
          </button>
          {current && (
            <div style={muted}>
              <a href={current.link} onClick={(ev) => (ev.preventDefault(), router.open(current.link))}>Context Brief</a> · updated {new Date(current.at).toLocaleString()}
            </div>
          )}
          {blocked && <div style={muted}>Unlocks when the grill has cleared. {blocked}</div>}
        </div>
      )}
      <button onClick={regrill} style={{ marginTop: 8 }}>
        {verdict ? 'Re-grill this epic' : 'Grill this epic'}
      </button>
      {note && <p role="status" style={muted}>{note}</p>}
    </div>
  );
}

function resolvedTitle(c: Conflict) {
  const how = c.resolution!.how;
  const name = c.evidence[0]?.title;
  if (c.lens === 'owner' && how === 'involved') return `Involved ${name} as a watcher`;
  if (c.status === 'fixed') return c.lens === 'owner' ? `${name} is involved now` : 'Fixed by updating the epic';
  if (c.lens === 'owner' && how === 'accepted') return `Noted ${name}'s ownership without involving them`;
  if (c.lens === 'owner' && how === 'overridden') return `Proceeding without ${name}`;
  if (c.lens === 'duplicate' && (how === 'accepted' || how === 'overridden')) return `${DUP_LABEL[how]} ${c.evidence[0]?.sourceId}`;
  if (c.lens === 'incident' && how === 'accepted') return 'Acknowledged: the epic already handles it';
  if (c.lens === 'incident' && how === 'overridden') return 'Going ahead without following the lesson';
  return LABEL[how];
}

function ConflictBody({ c }: { c: Conflict }) {
  if (c.lens === 'owner')
    return (
      <>
        {c.evidence.map((e) => (
          <div key={e.sourceId}>
            <strong>{e.title}</strong> owns {e.excerpt}, which this epic touches.
            <div style={muted}>Owner not involved · {e.detail}</div>
          </div>
        ))}
      </>
    );
  if (c.lens === 'incident')
    return (
      <>
        {c.evidence.map((e) => (
          <div key={e.sourceId}>
            <div style={{ fontWeight: 600, color: '#ae2e24' }}>Past incident</div>
            <a href={e.link} onClick={(ev) => (ev.preventDefault(), router.open(e.link))}>{e.title}</a>
            {e.detail && <div style={muted}>{e.detail}</div>}
            <div style={{ marginTop: 6 }}><b>Risk:</b> {c.claim}</div>
            <div style={{ marginTop: 6 }}><b>The postmortem recommends:</b></div>
            <blockquote style={{ margin: '6px 0', paddingLeft: 10, borderLeft: '2px solid #dcdfe4' }}>“{e.excerpt}”</blockquote>
          </div>
        ))}
      </>
    );
  if (c.lens === 'duplicate')
    return (
      <>
        {c.evidence.map((e) => (
          <div key={e.sourceId}>
            <a href={e.link} onClick={(ev) => (ev.preventDefault(), router.open(e.link))}>{e.sourceId}</a> {e.title.slice(e.sourceId.length + 2)}
            <div style={muted}>Overlapping work · {e.detail}</div>
            <div style={{ marginTop: 6 }}><b>Overlap:</b> {c.claim}</div>
            <blockquote style={{ margin: '6px 0', paddingLeft: 10, borderLeft: '2px solid #dcdfe4' }}>“{e.excerpt}”</blockquote>
          </div>
        ))}
      </>
    );
  return (
    <>
      <strong>{c.claim}</strong>
      {c.evidence.map((e) => (
        <div key={e.sourceId}>
          <blockquote style={{ margin: '6px 0', paddingLeft: 10, borderLeft: '2px solid #dcdfe4' }}>“{e.excerpt}”</blockquote>
          <a href={e.link} onClick={(ev) => (ev.preventDefault(), router.open(e.link))}>{e.title}</a>
        </div>
      ))}
      <div style={{ marginTop: 6 }}><b>Why:</b> {c.rationale}</div>
      <div style={muted}>Decided {c.decidedAt} · Owner {c.owner} · {c.tier === 'suspected' ? 'Found by search; not labelled as a decision' : 'Trusted decision'}</div>
    </>
  );
}

type How = 'accept' | 'update' | 'override' | 'confirm' | 'dismiss' | 'involve';
const LABEL = { accepted: 'Accepted', overridden: 'Overridden', updated: 'Marked Update', dismissed: 'Dismissed as not a decision', involved: 'Involved as a watcher' };
const DUP_LABEL = { accepted: 'Coordinating with', overridden: 'Proceeding separately from' };

function Resolve({ onResolve, disabled, lens }: { onResolve: (how: How, reason?: string) => Promise<boolean>; disabled: boolean; lens: Conflict['lens'] }) {
  const duplicate = lens === 'duplicate';
  const owner = lens === 'owner';
  const incident = lens === 'incident';
  const [overriding, setOverriding] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const run = (how: How) => (setBusy(true), onResolve(how, how === 'override' ? reason : undefined).finally(() => setBusy(false)));
  if (!overriding)
    return (
      <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
        {owner && (
          <button disabled={busy || disabled} onClick={() => run('involve')} title="Add them as a watcher of this epic">Involve</button>
        )}
        {duplicate ? (
          <button disabled={busy || disabled} onClick={() => run('accept')} title="Work this out with the other team">Coordinate</button>
        ) : owner ? (
          <button disabled={busy || disabled} onClick={() => run('accept')} title="Noted; don't add them">Accept</button>
        ) : incident ? (
          <button disabled={busy || disabled} onClick={() => run('accept')} title="Acknowledged: the epic already handles this lesson">Accept</button>
        ) : (
          <button disabled={busy || disabled} onClick={() => run('accept')} title="Keep the decision; change course on the epic">Accept</button>
        )}
        <button disabled={busy || disabled} onClick={() => run('update')} title={incident ? "I'll change the epic to follow the recommendation; the next grill checks it" : "I'll change the epic; the next grill checks the fix"}>Update</button>
        <button disabled={busy || disabled} onClick={() => setOverriding(true)} title="Go ahead anyway, with a written reason">{duplicate ? 'Proceed separately…' : 'Override…'}</button>
      </div>
    );
  return (
    <div style={{ marginTop: 8 }}>
      <label style={{ display: 'block', fontWeight: 600 }}>
        {owner ? 'Why go ahead without them? The reason is kept on this conflict.' : incident ? "Why go ahead without following the postmortem's recommendation? The reason is kept on this conflict." : duplicate ? 'Why build this separately? The reason is kept on this conflict.' : "Why go ahead anyway? This becomes the new decision's rationale, and the old decision's owner is mentioned on the epic."}
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={1000} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 4, font: 'inherit' }} />
      </label>
      <div style={{ marginTop: 6, display: 'flex', gap: 8 }}>
        <button disabled={busy || disabled || !reason.trim()} onClick={() => run('override')}>{busy ? 'Saving…' : duplicate || owner || incident ? 'Proceed with this reason' : 'Override with this reason'}</button>
        <button disabled={busy} onClick={() => setOverriding(false)}>Cancel</button>
      </div>
    </div>
  );
}

function Admin() {
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  async function reset() {
    setConfirming(false);
    setBusy(true);
    setLog([]);
    try {
      setLog([...((await invoke('resetDemo')) as { log: string[] }).log, 'Done.']);
    } catch (e) {
      setLog([`Error: ${e}`]);
    }
    setBusy(false);
  }
  async function load() {
    setBusy(true);
    setLog([]);
    try {
      let step: number | null = 0;
      while (step !== null) {
        const r = (await invoke('loadDemoStep', { step })) as { log: string[]; next: number | null };
        setLog((l) => [...l, ...r.log]);
        step = r.next;
      }
      setLog((l) => [...l, 'Done.']);
    } catch (e) {
      setLog((l) => [...l, `Error: ${e}`]);
    }
    setBusy(false);
  }
  return (
    <div>
      <h2>Precedent</h2>
      <p>Seeds the fictional Kestrel payments startup: a Decisions space (incl. ADR-007 and the INC-42 postmortem), projects KMOB and KAPI, the GraphQL gateway epic, the overlapping payload epic and a second GraphQL epic for after an override. Safe to click twice.</p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button disabled={busy} onClick={load}>{busy ? 'Working…' : 'Load demo workspace'}</button>
        {confirming ? (
          <>
            <span>Clear the verdicts of the Kestrel demo epics, the watchers Precedent added to them, the Kestrel space's Decision Records and the rows of its Decision Log page? Kestrel's pages and issues stay.</span>
            <button onClick={reset}>Yes, reset demo data</button>
            <button onClick={() => setConfirming(false)}>Cancel</button>
          </>
        ) : (
          <button disabled={busy} onClick={() => setConfirming(true)}>Reset demo data</button>
        )}
      </div>
      <ul>{log.map((line, i) => <li key={i}>{line}</li>)}</ul>
      <Gate />
    </div>
  );
}

type GateProject = { key: string; name: string; on: boolean };

function Gate() {
  const [projects, setProjects] = useState<GateProject[] | null>(null);
  const [error, setError] = useState('');
  const load = () => invoke('gateProjects').then((r) => setProjects((r as { projects: GateProject[] }).projects), (e) => setError(String(e)));
  useEffect(() => void load(), []);
  const toggle = (project: string, on: boolean) => invoke('setGate', { project, on }).then(load, (e) => setError(String(e)));
  const [added, setAdded] = useState<Record<string, string>>({});
  const add = (project: string) => {
    setAdded({ ...added, [project]: 'Adding…' });
    invoke('addGate', { project }).then(
      (r) => {
        const { ok, message } = r as { ok: boolean; message: string };
        setAdded((a) => ({ ...a, [project]: ok ? message : `${message} Use the manual steps above.` }));
        load();
      },
      (e) => setAdded((a) => ({ ...a, [project]: `${e} Use the manual steps above.` })),
    );
  };
  return (
    <section>
      <h3>Gate</h3>
      <p>
        With the gate on, an epic can't move through a transition that carries the <b>Precedent gate</b> validator while its grill is missing, out of date, has open
        conflicts, or has conflicts marked Update that no re-grill has confirmed.
      </p>
      <p>
        <b>The switch alone doesn't add the gate.</b> It only decides whether a validator that is already on the workflow blocks. <b>Add to workflow</b> puts the
        validator on the transitions into <b>In Progress</b> and turns the switch on, when the workflow is used by that project alone and Jira's check passes. Otherwise,
        add it by hand: Project settings → Workflows → edit the workflow, select the transition into <b>In Progress</b>, add the rule <b>Precedent gate</b>, and update
        the workflow.
      </p>
      {error && <p role="alert">Error: {error}</p>}
      {projects === null ? (
        <p>Loading projects…</p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {projects.map((p) => (
            <li key={p.key}>
              <label>
                <input type="checkbox" checked={p.on} onChange={(e) => toggle(p.key, e.target.checked)} /> Gate on for {p.name} ({p.key})
              </label>{' '}
              <button onClick={() => add(p.key)} disabled={added[p.key] === 'Adding…'}>
                Add to workflow
              </button>
              {added[p.key] && <div role="status">{added[p.key]}</div>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

view.getContext().then((ctx) => {
  createRoot(document.getElementById('root')!).render(
    ctx.moduleKey === 'precedent-admin' ? <Admin /> : <Panel issueKey={(ctx.extension as any).issue.key} />,
  );
});
