/**
 * The light Garden's eight screens (docs/extraction.md, seam S8). v1 reads
 * every screen and makes the core writes: memory delete, restore and redact;
 * a decision on a companion's deletion proposal; persona card fields and
 * prompt layers, with rollback; relationship proposals; concern resolve and
 * transition; and the capability tier and scheduler owner files, which
 * answer restart-needed (decision b).
 */
import { useState } from 'react';
import {
  CARD_FIELDS,
  TIERS,
  path,
  type BiographicalClaim,
  type CardField,
  type Constitution,
  type Contact,
  type Deleted,
  type DeletionProposal,
  type Garden,
  type GraphProposal,
  type HistoryEntry,
  type Identity,
  type LayerDetail,
  type Memory,
  type MemoryDeletions,
  type MemoryDetail,
  type MemoryPage,
  type MemorySearch,
  type NorthStar,
  type Overview,
  type PromptLayer,
  type Prompts,
  type SessionList,
  type Settings,
  type SettingsSaved,
} from './api.ts';
import { AutomataScreen } from './automata-screen.tsx';
import { Conversation, TurnList } from './conversation.tsx';
import { LayerDiffView } from './directives.tsx';
import { EmotionFacts, FocusList, InnerLifeScreen } from './inner-life-screen.tsx';
import {
  Badge,
  Card,
  Chip,
  Empty,
  Facts,
  Failure,
  FilterBar,
  Mono,
  Muted,
  Page,
  RestartNeeded,
  Section,
  Show,
  StatGrid,
  memoryTypeTone,
  statusTone,
  useLoad,
  useWrite,
  when,
  type ScreenKey,
} from './ui.tsx';

export interface PaneToggle {
  readonly shown: boolean;
  readonly toggle: () => void;
}

export function GardenScreen({ garden, screen, pane }: { garden: Garden; screen: ScreenKey; pane?: PaneToggle }) {
  return (
    <Page garden={garden} screen={screen}>
      {screen === 'overview' && <OverviewScreen garden={garden} />}
      {screen === 'memories' && <MemoriesScreen garden={garden} pane={pane} />}
      {screen === 'persona' && <PersonaScreen garden={garden} />}
      {screen === 'people' && <PeopleScreen garden={garden} />}
      {screen === 'sessions' && <SessionsScreen garden={garden} />}
      {screen === 'inner-life' && <InnerLifeScreen garden={garden} />}
      {screen === 'automata' && <AutomataScreen garden={garden} />}
      {screen === 'settings' && <SettingsScreen garden={garden} />}
    </Page>
  );
}

const pad = (n: number) => n.toFixed(2);

function OverviewScreen({ garden }: { garden: Garden }) {
  const overview = useLoad<Overview>(garden.rest, path.overview, garden.scopeKey);
  return (
    <Show loaded={overview}>
      {(o) => {
        const failedTasks = o.heartbeat.tasks.filter((t) => t.lastOutcome === 'failed' || t.lastError !== undefined);
        return (
          <>
            {o.restartRequired && <RestartNeeded />}
            <StatGrid items={[
              ['Model', `${o.model.provider} / ${o.model.modelId}`],
              ['Capability tier', o.tier.tier, 'info'],
              ...(o.executionMode === undefined
                ? []
                : [['Execution mode', `automata: ${o.executionMode.automata} · free time: ${o.executionMode.freeTime}`] as const]),
              ['Open concerns', String(o.openConcerns.length), o.openConcerns.length > 0 ? 'warn' : 'ok'],
              ['Scheduled tasks', failedTasks.length > 0 ? `${failedTasks.length} failed / ${o.heartbeat.tasks.length}` : `${o.heartbeat.tasks.length} active`, failedTasks.length > 0 ? 'danger' : 'ok'],
            ]} />
            <FilterBar>
              <button type="button" className="g-btn g-btn--primary" onClick={() => garden.navigate('/garden-automata')}>Audit automata</button>
              <button type="button" className="g-btn" onClick={() => garden.navigate('/garden-inner-life')}>Audit free time & introspection</button>
              <button type="button" className="g-btn" onClick={() => garden.navigate('/garden-sessions')}>Inspect sessions</button>
            </FilterBar>
            <div className="g-split">
              <div>
                {failedTasks.length > 0 && (
                  <Section title={`Failed scheduled tasks (${failedTasks.length})`} kicker="Attention needed">
                    {failedTasks.map((task) => (
                      <Card key={task.id} accent="danger">
                        <div className="g-card-header">
                          <div className="g-card-title">
                            <Badge tone="danger">failed</Badge>
                            <strong>{task.name}</strong>
                          </div>
                          <Mono>{task.id}</Mono>
                        </div>
                        <div style={{ marginTop: 6 }}>
                          <Muted>{task.lastError ?? task.lastOutcome ?? 'failed'}</Muted>
                        </div>
                      </Card>
                    ))}
                  </Section>
                )}
                <Section title="Open concerns" kicker="Intention">
                  {o.openConcerns.length === 0 ? <Empty what="open concerns" /> : (
                    <ul className="g-list">
                      {o.openConcerns.map((c) => (
                        <li key={c.id}>
                          <Badge tone={c.priority === 'high' ? 'danger' : 'warn'}>{c.priority}</Badge>
                          <span>{c.text}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
                <Section title="Heartbeat" kicker="The Rhythms">
                  {o.heartbeat.tasks.length === 0 ? <Empty what="scheduled tasks" /> : (
                    <ul className="g-list">
                      {o.heartbeat.tasks.map((task) => (
                        <li key={task.id}>
                          <div className="g-card-header">
                            <div className="g-card-title">
                              <strong>{task.name}</strong>
                              <Badge tone={statusTone(task.state)}>{task.state}</Badge>
                              {task.lastOutcome !== undefined && <Badge tone={statusTone(task.lastOutcome)}>last {task.lastOutcome}</Badge>}
                            </div>
                            {task.lastError !== undefined && task.lastError !== '' && <Badge tone="danger">{task.lastError}</Badge>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
                <Section title="Recent turns" kicker="The Branches">
                  <TurnList turns={o.recentTurns} />
                </Section>
              </div>
              <div>
                <Section title="Runtime posture" kicker="Companion">
                  <Card accent="ok">
                    <Facts rows={[
                      ['Companion', <Mono>{o.companionId}</Mono>],
                      ['Model', <Mono>{`${o.model.provider} / ${o.model.modelId}`}</Mono>],
                      ['Capability tier', <Badge tone="info">{o.tier.tier}</Badge>],
                      ...(o.executionMode === undefined ? [] : [['Execution mode', `automata: ${o.executionMode.automata} · free time: ${o.executionMode.freeTime}`] as const]),
                      ['Latest session', o.latestSession === null ? '—' : `${o.latestSession.messageCount} messages, ${when(o.latestSession.lastActivityAt)}`],
                    ]} />
                  </Card>
                </Section>
                <Section title="Focus" kicker="Attention">
                  <FocusList focus={o.focus} />
                </Section>
                <Section title="Emotion" kicker="Affective state">
                  <Card accent="info">
                    <EmotionFacts emotion={o.emotion} />
                  </Card>
                </Section>
              </div>
            </div>
          </>
        );
      }}
    </Show>
  );
}

function MemoryFacts({ memory }: { memory: Memory }) {
  return (
    <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
      <Badge tone={memoryTypeTone(memory.type)}>{memory.type}</Badge>
      <Badge tone={memory.sensitivity === 'confidential' ? 'danger' : 'muted'}>{memory.sensitivity}</Badge>
      <Muted>importance {memory.importance} · {when(memory.extractedAt)}</Muted>
    </div>
  );
}

/** One memory: its detail on request, and the redact, delete and restore writes. */
function MemoryRow({ garden, memory, onChanged, onDeleted }: { garden: Garden; memory: Memory; onChanged: () => void; onDeleted: (deleted: Deleted) => void }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<null | 'delete' | 'redact'>(null);
  const [text, setText] = useState(memory.text);
  const [reason, setReason] = useState('');
  const detail = useLoad<MemoryDetail>(garden.rest, open ? path.memory(memory.id) : null, garden.scopeKey);
  const write = useWrite(garden.rest);
  const why = reason.trim();
  const close = () => {
    setEditing(null);
    setReason('');
  };
  return (
    <Card label={`memory ${memory.id}`} accent={memoryTypeTone(memory.type)} selected={editing !== null}>
      <div className="g-prose">{memory.text}</div>
      <MemoryFacts memory={memory} />
      <Failure error={write.error} />
      {open && (
        <div className="g-detail-well">
          <Show loaded={detail}>
            {({ memory: full }) => (
              <Facts rows={[
                ['Id', <Mono>{full.id}</Mono>],
                ['Source', full.sourceType ?? '—'],
                ['Written by', <Mono>{full.provenance?.toolName ?? '—'}</Mono>],
                ['Confidence', full.confidence === undefined ? '—' : pad(full.confidence)],
                ['Tags', [...(full.tags ?? []), ...(full.scopeTags ?? [])].join(', ') || '—'],
              ]} />
            )}
          </Show>
        </div>
      )}
      {editing === 'redact' && (
        <div className="g-form-stack">
          <textarea aria-label="Redacted text" rows={3} className="g-textarea" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="g-form-row">
            <input aria-label="Reason" placeholder="Reason for redaction" className="g-input" style={{ flex: '1 1 200px' }} value={reason} onChange={(e) => setReason(e.target.value)} />
            <button type="button" className="g-btn g-btn--primary" disabled={write.busy || why === '' || text.trim() === ''}
              onClick={() => write.run(path.patchMemory(memory.id), { method: 'PATCH', body: { text, reason: why } }, () => { close(); onChanged(); })}>Save redaction</button>
            <button type="button" className="g-btn" onClick={close}>Cancel</button>
          </div>
        </div>
      )}
      {editing === 'delete' && (
        <div className="g-form-stack">
          <div className="g-form-row">
            <input aria-label="Reason" placeholder="Reason (optional)" className="g-input" style={{ flex: '1 1 200px' }} value={reason} onChange={(e) => setReason(e.target.value)} />
            <button type="button" className="g-btn g-btn--danger" disabled={write.busy} onClick={() => write.run<Deleted>(path.deleteMemory(memory.id), { method: 'POST', body: why === '' ? {} : { reason: why } }, onDeleted)}>Delete</button>
            <button type="button" className="g-btn" onClick={close}>Cancel</button>
          </div>
        </div>
      )}
      {editing === null && (
        <div className="g-card-actions">
          <button type="button" className="g-btn" onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>
          <button type="button" className="g-btn" onClick={() => { setText(memory.text); setEditing('redact'); }}>Redact…</button>
          <button type="button" className="g-btn g-btn--danger" onClick={() => setEditing('delete')}>Delete…</button>
        </div>
      )}
    </Card>
  );
}

export function DeletionProposals({ garden }: { garden: Garden }) {
  const deletions = useLoad<MemoryDeletions>(garden.rest, path.memoryDeletions, garden.scopeKey);
  const write = useWrite(garden.rest);
  const decide = (proposal: DeletionProposal, decision: 'approve' | 'reject') =>
    write.run(path.decideDeletion(proposal.id, decision), { method: 'POST' }, deletions.reload);
  const restore = (deleteId: string) => write.run(path.restoreMemory, { method: 'POST', body: { deleteId } }, deletions.reload);
  return (
    <Show loaded={deletions}>
      {(d) => (
        <>
          <Failure error={write.error} />
          {d.pending.length === 0 ? <Empty what="deletions waiting for a decision" /> : d.pending.map((proposal) => (
            <Card key={proposal.id} label={`proposal ${proposal.id}`} accent={proposal.awaitingHostTurn === true ? 'warn' : 'danger'}>
              <div className="g-prose">{proposal.explanation}</div>
              <div style={{ marginTop: 8 }}>
                <Badge tone="warn">{proposal.justificationCategory}</Badge>
                <Badge tone={statusTone(proposal.status)}>{proposal.status}</Badge>
                <Muted>{when(proposal.proposedAt)}</Muted>
              </div>
              {proposal.awaitingHostTurn === true ? (
                <p style={{ margin: '8px 0 0' }}><Muted>The Hermes turn that asked for this is still deciding it.</Muted></p>
              ) : (
                <div className="g-card-actions">
                  <button type="button" className="g-btn g-btn--danger" disabled={write.busy} onClick={() => decide(proposal, 'approve')}>Approve deletion</button>
                  <button type="button" className="g-btn g-btn--positive" disabled={write.busy} onClick={() => decide(proposal, 'reject')}>Keep the memory</button>
                </div>
              )}
            </Card>
          ))}
          {d.recoverable.length > 0 && (
            <Section title="Recoverable" kicker="Soft-deleted">
              {d.recoverable.map((proposal) => (
                <Card key={proposal.id} label={`recoverable ${proposal.id}`} accent="muted">
                  <div className="g-prose">{proposal.explanation}</div>
                  {proposal.deleteId !== undefined && (
                    <div className="g-card-actions">
                      <button type="button" className="g-btn g-btn--positive" disabled={write.busy} onClick={() => restore(proposal.deleteId as string)}>Restore</button>
                    </div>
                  )}
                </Card>
              ))}
            </Section>
          )}
        </>
      )}
    </Show>
  );
}

function MemoriesScreen({ garden, pane }: { garden: Garden; pane: PaneToggle | undefined }) {
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [lastDeleted, setLastDeleted] = useState<Deleted | null>(null);
  const page = useLoad<MemoryPage>(garden.rest, query === '' ? path.memories : null, garden.scopeKey);
  const search = useLoad<MemorySearch>(garden.rest, query === '' ? null : path.memorySearch(query), garden.scopeKey);
  const write = useWrite(garden.rest);
  const reload = () => (query === '' ? page.reload() : search.reload());
  const deleted = (answer: Deleted) => {
    setLastDeleted(answer);
    reload();
  };
  const restore = (deleteId: string) => write.run(path.restoreMemory, { method: 'POST', body: { deleteId } }, () => {
    setLastDeleted(null);
    reload();
  });
  const list = (memories: readonly Memory[]) => memories.length === 0 ? <Empty what="memories" /> : memories.map((memory) => (
    <MemoryRow key={memory.id} garden={garden} memory={memory} onChanged={reload} onDeleted={deleted} />
  ));
  return (
    <>
      <form className="g-toolbar" onSubmit={(e) => { e.preventDefault(); setQuery(draft.trim()); }}>
        <input aria-label="Search memories" placeholder="Search memories…" className="g-input" style={{ flex: '1 1 240px' }} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button type="submit" className="g-btn g-btn--primary">Search</button>
        {query !== '' && <button type="button" className="g-btn" onClick={() => { setDraft(''); setQuery(''); }}>Show all</button>}
      </form>
      <Failure error={write.error} />
      {lastDeleted !== null && (
        <p role="status" className="g-undo-bar">
          <span>Memory deleted.</span>
          <button type="button" className="g-btn g-btn--positive" disabled={write.busy} onClick={() => restore(lastDeleted.deleteId)}>Undo</button>
        </p>
      )}
      <Section title={query === '' ? 'Memories' : `Matching “${query}”`} kicker="The Roots">
        {query === '' ? (
          <Show loaded={page}>
            {(p) => (
              <>
                <p style={{ margin: '0 0 10px' }}>
                  <Muted>{p.pagination.total} memories{p.withheldBySubjectAuthorizationCount === undefined || p.withheldBySubjectAuthorizationCount === 0 ? '' : `, ${p.withheldBySubjectAuthorizationCount} withheld`}</Muted>
                </p>
                {list(p.memories)}
              </>
            )}
          </Show>
        ) : (
          <Show loaded={search}>{(s) => list(s.results)}</Show>
        )}
      </Section>
      <Section
        title="Deletions the companion asked for"
        kicker="Consent gate"
        right={pane !== undefined && (
          <button type="button" className="g-btn" onClick={pane.toggle}>{pane.shown ? 'Hide the side pane' : 'Show beside the chat'}</button>
        )}
      >
        <DeletionProposals garden={garden} />
      </Section>
    </>
  );
}

function History({ entries, onRollback, busy }: { entries: readonly HistoryEntry[]; onRollback: (version: number) => void; busy: boolean }) {
  if (entries.length === 0) return <Empty what="earlier versions" />;
  return (
    <ul className="g-list" style={{ marginTop: 8 }}>
      {entries.map((entry) => (
        <li key={entry.version} className="g-card-header">
          <div>
            <strong>v{entry.version}</strong>{' '}
            <Muted>· {entry.timestamp} · {entry.updatedBy}{entry.reason === undefined ? '' : ` · ${entry.reason}`}</Muted>
          </div>
          <button type="button" className="g-btn" disabled={busy} onClick={() => onRollback(entry.version)}>Roll back to v{entry.version}</button>
        </li>
      ))}
    </ul>
  );
}

function LayerRow({ garden, layer, canWrite, onChanged }: { garden: Garden; layer: PromptLayer; canWrite: boolean; onChanged: () => void }) {
  const [content, setContent] = useState<string | null>(null);
  const [view, setView] = useState<null | 'diff' | 'history'>(null);
  const detail = useLoad<LayerDetail>(garden.rest, view === 'history' ? path.layer(layer.id) : null, garden.scopeKey);
  const write = useWrite(garden.rest);
  const editable = layer.type !== 'operator' || canWrite;
  const changed = () => {
    setContent(null);
    detail.reload();
    onChanged();
  };
  return (
    <Card label={`layer ${layer.id}`} accent={layer.enabled ? 'ok' : 'muted'} selected={content !== null || view !== null}>
      <div className="g-card-header">
        <div className="g-card-title">
          <strong>{layer.name}</strong>
          <Badge tone={layer.enabled ? 'ok' : 'muted'}>{layer.enabled ? 'on' : 'off'}</Badge>
          <Badge tone="info">{layer.type}</Badge>
          <Mono>{layer.identifier}</Mono>
        </div>
        <Muted>v{layer.version} · {layer.updatedAt}</Muted>
      </div>
      <Failure error={write.error} />
      {content === null ? (
        <div className="g-card-actions">
          {editable && <button type="button" className="g-btn g-btn--primary" onClick={() => setContent(layer.content)}>Edit</button>}
          <button type="button" className="g-btn" onClick={() => setView(view === 'diff' ? null : 'diff')}>{view === 'diff' ? 'Hide change' : 'Last change'}</button>
          <button type="button" className="g-btn" onClick={() => setView(view === 'history' ? null : 'history')}>{view === 'history' ? 'Hide history' : 'History'}</button>
        </div>
      ) : (
        <div className="g-form-stack">
          <textarea aria-label={`${layer.name} content`} rows={8} className="g-textarea g-textarea--mono" value={content} onChange={(e) => setContent(e.target.value)} />
          <div className="g-form-row">
            <button type="button" className="g-btn g-btn--primary" disabled={write.busy} onClick={() => write.run(path.layer(layer.id), { method: 'PATCH', body: { content } }, changed)}>Save</button>
            <button type="button" className="g-btn" onClick={() => setContent(null)}>Cancel</button>
          </div>
        </div>
      )}
      {view === 'diff' && <LayerDiffView rest={garden.rest} layerId={layer.id} />}
      {view === 'history' && (
        <Show loaded={detail}>
          {(d) => <History entries={d.layerHistory ?? []} busy={write.busy || !editable} onRollback={(version) => write.run(path.layerRollback(layer.id), { method: 'POST', body: { version } }, changed)} />}
        </Show>
      )}
    </Card>
  );
}

function PersonaScreen({ garden }: { garden: Garden }) {
  const identity = useLoad<Identity>(garden.rest, path.identity, garden.scopeKey);
  const prompts = useLoad<Prompts>(garden.rest, path.prompts, garden.scopeKey);
  const constitution = useLoad<Constitution>(garden.rest, path.constitution, garden.scopeKey);
  const northStar = useLoad<NorthStar>(garden.rest, path.northStar, garden.scopeKey);
  const write = useWrite(garden.rest);
  const [field, setField] = useState<{ name: CardField; value: string } | null>(null);
  return (
    <>
      <Failure error={write.error} />
      <Section title="Persona card" kicker="The Seeds">
        <Show loaded={identity}>
          {(i) => (
            <>
              <p style={{ margin: '0 0 10px' }}><Badge tone="info">Version {i.version}</Badge></p>
              {CARD_FIELDS.map((name) => (
                <Card key={name} label={`card ${name}`} selected={field?.name === name}>
                  <div className="g-card-header" style={{ marginBottom: 6 }}>
                    <div className="g-kicker" style={{ margin: 0 }}>{name}</div>
                    {field?.name !== name && (
                      <button type="button" className="g-btn" onClick={() => setField({ name, value: i.card.data[name] })}>Edit</button>
                    )}
                  </div>
                  {field?.name === name ? (
                    <div className="g-form-stack" style={{ marginTop: 6, paddingTop: 6 }}>
                      <textarea aria-label={name} rows={4} className="g-textarea" value={field.value} onChange={(e) => setField({ name, value: e.target.value })} />
                      <div className="g-form-row">
                        <button type="button" className="g-btn g-btn--primary" disabled={write.busy} onClick={() => write.run(path.identityField, { method: 'PATCH', body: { field: name, value: field.value } }, () => { setField(null); identity.reload(); })}>Save</button>
                        <button type="button" className="g-btn" onClick={() => setField(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div className="g-prose">{i.card.data[name] === '' ? <Muted>(empty)</Muted> : i.card.data[name]}</div>
                  )}
                </Card>
              ))}
              <Section title="Card history" kicker="Revisions">
                <History entries={i.history} busy={write.busy} onRollback={(version) => write.run(path.identityRollback, { method: 'POST', body: { version } }, identity.reload)} />
              </Section>
            </>
          )}
        </Show>
      </Section>
      <Section title="Prompt layers" kicker="The Soil">
        <Show loaded={prompts}>
          {(p) => p.layers.length === 0 ? <Empty what="prompt layers" /> : (
            <>{p.layers.map((l) => <LayerRow key={l.id} garden={garden} layer={l} canWrite={p.canWriteOperatorLayers} onChanged={prompts.reload} />)}</>
          )}
        </Show>
      </Section>
      <Section title="Values" kicker="The Journal">
        <Show loaded={constitution}>
          {(c) => c.companionLayer === null ? <Empty what="values the companion has derived yet" /> : (
            <Card label="values" accent="info">
              <div className="g-kicker" style={{ marginBottom: 6 }}>{c.companionLayer.title} (the companion writes this layer)</div>
              <div className="g-prose">{c.companionLayer.content}</div>
            </Card>
          )}
        </Show>
      </Section>
      <Section title="North star" kicker="Guiding principles">
        <Show loaded={northStar}>
          {(n) => n.items.length === 0 ? <Empty what="north-star items" /> : n.items.map((item) => (
            <Card key={item.id} label={`north star ${item.id}`} accent={item.enabled ? 'warn' : 'muted'}>
              <div className="g-card-header" style={{ marginBottom: 6 }}>
                <div className="g-card-title">
                  <strong>{item.title}</strong>
                  <Badge tone={item.enabled ? 'ok' : 'muted'}>{item.enabled ? 'on' : 'off'}</Badge>
                  <Muted>· {item.scope}</Muted>
                </div>
              </div>
              <div className="g-prose">{item.content}</div>
            </Card>
          ))}
        </Show>
      </Section>
    </>
  );
}

function PeopleScreen({ garden }: { garden: Garden }) {
  const contacts = useLoad<{ contacts: Contact[] }>(garden.rest, path.contacts, garden.scopeKey);
  const claims = useLoad<{ claims: BiographicalClaim[] }>(garden.rest, path.claims, garden.scopeKey);
  const proposals = useLoad<{ proposals: GraphProposal[] }>(garden.rest, path.graphProposals, garden.scopeKey);
  const write = useWrite(garden.rest);
  const decide = (proposal: GraphProposal, decision: 'approve' | 'reject') =>
    write.run(path.decideGraphProposal(proposal.id, decision), decision === 'approve' ? { method: 'POST', body: {} } : { method: 'POST' }, proposals.reload);
  return (
    <>
      <Section title="Contacts" kicker="The Visitors">
        <Show loaded={contacts}>
          {(c) => c.contacts.length === 0 ? <Empty what="contacts" /> : (
            <div className="g-card-grid">
              {c.contacts.map((contact) => (
                <Card key={contact.id} label={`contact ${contact.id}`} accent="ok">
                  <div className="g-card-header">
                    <strong>{contact.displayName}</strong>
                    <Badge tone="info">{contact.trustLevel}</Badge>
                  </div>
                  <div style={{ marginTop: 6 }}>
                    <Muted>{contact.relationshipType} · last seen {contact.lastSeen}</Muted>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </Show>
      </Section>
      <Section title="Biographical claims" kicker="Social memory">
        <Show loaded={claims}>
          {(c) => c.claims.length === 0 ? <Empty what="claims" /> : (
            <ul className="g-list">
              {c.claims.map((claim) => (
                <li key={claim.id}>
                  <strong>{claim.kind}</strong>{' '}
                  <Badge tone={statusTone(claim.status)}>{claim.status}</Badge>
                  {claim.derivation !== undefined && <Muted>· {claim.derivation}</Muted>}
                </li>
              ))}
            </ul>
          )}
        </Show>
      </Section>
      <Section title="Relationship proposals" kicker="Graph review">
        <Failure error={write.error} />
        <Show loaded={proposals}>
          {(p) => p.proposals.length === 0 ? <Empty what="relationship proposals" /> : p.proposals.map((proposal) => (
            <Card key={proposal.id} label={`relationship ${proposal.id}`} accent={statusTone(proposal.status)}>
              <div className="g-card-header">
                <div className="g-card-title">
                  <strong>{proposal.sourceDisplayName} → {proposal.targetDisplayName}</strong>
                  <Muted>: {proposal.relationshipType}</Muted>
                </div>
                <Badge tone={statusTone(proposal.status)}>{proposal.status}</Badge>
              </div>
              <div style={{ marginTop: 6 }}><Muted>{proposal.rationale}</Muted></div>
              {proposal.status === 'pending' && (
                <div className="g-card-actions">
                  <button type="button" className="g-btn g-btn--positive" disabled={write.busy} onClick={() => decide(proposal, 'approve')}>Approve</button>
                  <button type="button" className="g-btn g-btn--danger" disabled={write.busy} onClick={() => decide(proposal, 'reject')}>Reject</button>
                </div>
              )}
            </Card>
          ))}
        </Show>
      </Section>
    </>
  );
}

type SessionKind = 'all' | 'free-time' | 'hermes' | 'internal';

function SessionsScreen({ garden }: { garden: Garden }) {
  const sessions = useLoad<SessionList>(garden.rest, path.sessions, garden.scopeKey);
  const [open, setOpen] = useState<string | null>(null);
  const [kind, setKind] = useState<SessionKind>('all');
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  return (
    <Show loaded={sessions}>
      {(s) => {
        const sorted = s.channels.slice().sort((a, b) => b.lastActivityAt - a.lastActivityAt);
        const visible = sorted.filter((row) => {
          if (kind === 'free-time' && !row.channelId.includes('free-time')) return false;
          if (kind === 'hermes' && !row.channelId.startsWith('api:hermes:')) return false;
          if (kind === 'internal' && !row.channelId.startsWith('internal:')) return false;
          if (needle !== '' && !row.channelId.toLowerCase().includes(needle) && !row.sessionId.toLowerCase().includes(needle)) return false;
          return true;
        });
        return (
          <>
            <FilterBar>
              <input
                aria-label="Filter sessions"
                placeholder="Filter by session or space id…"
                className="g-input"
                style={{ flex: '1 1 220px' }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <Chip active={kind === 'all'} onClick={() => setKind('all')}>All ({sorted.length})</Chip>
              <Chip active={kind === 'free-time'} onClick={() => setKind('free-time')}>Free time</Chip>
              <Chip active={kind === 'hermes'} onClick={() => setKind('hermes')}>Hermes</Chip>
              <Chip active={kind === 'internal'} onClick={() => setKind('internal')}>Internal</Chip>
            </FilterBar>
            {visible.length === 0 ? <Empty what="sessions" /> : visible.map((row) => {
              const isOpen = open === row.channelId;
              const isFreeTime = row.channelId.includes('free-time') || row.channelId.includes('reflection');
              return (
                <Card key={row.sessionId} label={`session ${row.sessionId}`} accent={isFreeTime ? 'info' : 'ok'} selected={isOpen} interactive>
                  <div className="g-card-header">
                    <div className="g-card-title">
                      <button type="button" className={isOpen ? 'g-btn g-btn--primary' : 'g-btn'} onClick={() => setOpen(isOpen ? null : row.channelId)}>{row.channelId}</button>
                      {isFreeTime && <Badge tone="info">inner</Badge>}
                    </div>
                    <Muted>{row.messageCount} messages · {when(row.lastActivityAt)}</Muted>
                  </div>
                  {isOpen && <Conversation garden={garden} conversationKey={row.channelId} />}
                </Card>
              );
            })}
          </>
        );
      }}
    </Show>
  );
}

function SettingsScreen({ garden }: { garden: Garden }) {
  const settings = useLoad<Settings>(garden.rest, path.settings, garden.scopeKey);
  const write = useWrite(garden.rest);
  const [tier, setTier] = useState<string | null>(null);
  const [scheduler, setScheduler] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const done = (answer: SettingsSaved) => {
    setSaved(answer.restartRequired);
    setTier(null);
    setScheduler(null);
    settings.reload();
  };
  const saveScheduler = (text: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setInvalid('The scheduler settings are not valid JSON.');
      return;
    }
    setInvalid(null);
    write.run(path.scheduler, { method: 'PUT', body: parsed }, done);
  };
  return (
    <Show loaded={settings}>
      {(s) => (
        <>
          {saved && <RestartNeeded />}
          <Failure error={invalid ?? write.error} />
          <div className="g-split">
            <Section title="Model" kicker="Active inference">
              <Card accent="ok">
                <Facts rows={[['Provider', <Mono>{s.model.provider}</Mono>], ['Model', <Mono>{s.model.modelId}</Mono>]]} />
                <p style={{ margin: '10px 0 0' }}><Muted>Set in the standalone config.</Muted></p>
              </Card>
            </Section>
            <Section title="Capability tier" kicker="Context budget">
              <Card accent="info">
                <div className="g-form-row">
                  <select aria-label="Capability tier" className="g-select" value={tier ?? s.tier.tier} onChange={(e) => setTier(e.target.value)}>
                    {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <button type="button" className="g-btn g-btn--primary" disabled={write.busy || tier === null || tier === s.tier.tier}
                    onClick={() => write.run(path.tier, { method: 'PUT', body: { tier, customTokens: s.tier.customTokens } }, done)}>Save tier</button>
                </div>
              </Card>
            </Section>
          </div>
          <Section title="Scheduler" kicker="Owner configuration" description="Mutable scheduler policy owned by this companion. Saved edits take effect after restarting Lite.">
            <Card>
              <textarea aria-label="Scheduler settings" rows={16} className="g-textarea g-textarea--mono"
                value={scheduler ?? JSON.stringify(s.scheduler, null, 2)} onChange={(e) => setScheduler(e.target.value)} />
              <div className="g-card-actions">
                <button type="button" className="g-btn g-btn--primary" disabled={write.busy || scheduler === null} onClick={() => saveScheduler(scheduler ?? '')}>Save scheduler</button>
              </div>
            </Card>
          </Section>
        </>
      )}
    </Show>
  );
}
