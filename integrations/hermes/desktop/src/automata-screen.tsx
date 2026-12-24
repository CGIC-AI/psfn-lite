/**
 * Automata audit screen: bus health and degradation reasons, class coverage
 * with failure reasons and handoff metrics, filterable/paginated run history,
 * and full Automata Bus event, finding, correction and lesson inspection.
 */
import { useState } from 'react';
import {
  path,
  type Automata,
  type AutomataLessonGroup,
  type AutomatonCoverage,
  type AutomatonRun,
  type BusCurrentFinding,
  type BusEvent,
  type BusFinding,
  type Garden,
} from './api.ts';
import {
  Badge,
  Card,
  Chip,
  Empty,
  Facts,
  FilterBar,
  Muted,
  Section,
  Show,
  StatGrid,
  controlStyle,
  duration,
  statusTone,
  useLoad,
  when,
  whenIso,
} from './ui.tsx';

const RUN_PAGE_SIZE = 20;
const BUS_PAGE_SIZE = 20;
const RUN_STATUSES = ['', 'failed', 'running', 'completed', 'cancelled'] as const;
const VERIFICATION_STATUSES = ['', 'verified', 'unverified', 'rejected'] as const;
type BusTab = 'events' | 'findings' | 'corrections' | 'lessons';

function countSummary(map: Readonly<Record<string, number>> | undefined): string {
  if (map === undefined) return '';
  return Object.entries(map)
    .filter(([, count]) => count > 0)
    .sort(([, a], [, b]) => b - a)
    .map(([key, count]) => `${key}: ${count}`)
    .join(', ');
}

function FindingBody({ finding }: { finding: BusFinding }) {
  return (
    <div style={{ marginTop: 4 }}>
      <div>
        <Badge tone={statusTone(finding.verificationStatus)}>{finding.verificationStatus}</Badge>
        {finding.confidence !== undefined && <Muted>confidence {finding.confidence.toFixed(2)} · </Muted>}
        <span>{finding.claim}</span>
      </div>
      {finding.evidence !== undefined && finding.evidence.length > 0 && (
        <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
          {finding.evidence.map((ev, index) => (
            <li key={`${ev.ref ?? ev.label ?? index}`}>
              <Muted>{[ev.kind, ev.label, ev.source, ev.ref, ev.summary].filter((v) => v !== undefined && v !== '').join(' · ') || 'evidence'}</Muted>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CoverageRow({
  id,
  workerKind,
  trigger,
  busEligibility,
  seen,
  activeClass,
  onSelectClass,
}: {
  id: string;
  workerKind: string;
  trigger: string;
  busEligibility: string;
  seen: AutomatonCoverage | undefined;
  activeClass: string;
  onSelectClass: (classId: string) => void;
}) {
  const failures = countSummary(seen?.failureReasons);
  const outcomes = countSummary(seen?.outcomes);
  const degraded = seen?.degradationReasons ?? [];
  const selected = activeClass === id;
  return (
    <Card label={`automaton class ${id}`}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div>
          <strong>{id}</strong>{' '}
          {seen !== undefined && <Badge tone={statusTone(seen.health)}>{seen.health}</Badge>}
          {seen?.exclusion !== undefined && seen.exclusion !== null && <Badge tone="muted">excluded: {seen.exclusion}</Badge>}
          {degraded.map((reason) => <Badge key={reason} tone="danger">{reason}</Badge>)}
        </div>
        <button type="button" style={controlStyle} onClick={() => onSelectClass(selected ? '' : id)}>
          {selected ? 'Clear class filter' : 'Filter runs'}
        </button>
      </div>
      <div style={{ marginTop: 4 }}>
        <Muted>
          {workerKind} · {trigger} · bus: {busEligibility}
          {seen?.busMode === undefined ? '' : ` (${seen.busMode})`}
          {seen === undefined ? '' : ` · ${seen.health}, ${seen.runs.total} runs, ${seen.runs.active} active, ${seen.runs.failed} failed`}
          {seen?.runs.completed === undefined ? '' : `, ${seen.runs.completed} completed`}
          {seen?.runs.cancelled !== undefined && seen.runs.cancelled > 0 ? `, ${seen.runs.cancelled} cancelled` : ''}
        </Muted>
      </div>
      {seen?.handoffs !== undefined && (
        <div style={{ marginTop: 2 }}>
          <Muted>
            handoffs: {seen.handoffs.usefulHandoffs} useful, {seen.handoffs.noFindingHandoffs} empty, {seen.handoffs.workerFindings} findings
            {seen.handoffs.emptyStreak > 0 ? `, empty streak ${seen.handoffs.emptyStreak}` : ''}
            {seen.terminalizationGaps !== undefined && seen.terminalizationGaps > 0 ? `, ${seen.terminalizationGaps} terminalization gaps` : ''}
          </Muted>
        </div>
      )}
      {outcomes !== '' && <div style={{ marginTop: 2 }}><Muted>outcomes: {outcomes}</Muted></div>}
      {failures !== '' && <div style={{ marginTop: 2 }}><Badge tone="danger">failures</Badge><Muted>{failures}</Muted></div>}
    </Card>
  );
}

function RunCard({ run, inspected, onToggleInspect }: { run: AutomatonRun; inspected: boolean; onToggleInspect: () => void }) {
  const startMs = run.startedAtMs ?? run.createdAtMs;
  const elapsed = duration(startMs, run.finishedAtMs);
  const custody = countSummary(run.artifactCustody);
  return (
    <Card label={`run ${run.runId}`}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div>
          <strong>{run.taskLabel ?? run.automatonClass}</strong>{' '}
          <Badge tone={statusTone(run.status)}>{run.status}</Badge>
          {run.outcome !== undefined && <Badge tone="info">{run.outcome}</Badge>}
          <Muted>{run.automatonClass}</Muted>
        </div>
        <button type="button" style={controlStyle} onClick={onToggleInspect}>
          {inspected ? 'All bus events' : 'Inspect'}
        </button>
      </div>
      <div style={{ marginTop: 4 }}>
        <Facts rows={[
          ['Run id', run.runId],
          ...(run.statusReason === undefined ? [] : [['Reason', run.statusReason] as const]),
          ...(run.createdAtMs === undefined && run.startedAtMs === undefined ? [] : [['Time', `${when(startMs)}${elapsed === '—' ? '' : ` · ${elapsed}`}`] as const]),
          ...(run.trigger === undefined && run.workerId === undefined ? [] : [['Worker', [run.trigger, run.workerId, run.workerGeneration === undefined ? undefined : `gen ${run.workerGeneration}`].filter((v) => v !== undefined).join(' · ')] as const]),
          ...(run.promotionState === undefined && run.foldState === undefined ? [] : [['Lifecycle', [run.promotionState === undefined ? undefined : `promotion: ${run.promotionState}`, run.foldState === undefined ? undefined : `fold: ${run.foldState}`, run.retentionState === undefined ? undefined : `retention: ${run.retentionState}`].filter((v) => v !== undefined).join(' · ')] as const]),
          ...(run.artifactCount === undefined ? [] : [['Artifacts', `${run.artifactCount}${custody === '' ? '' : ` (${custody})`}`] as const]),
          ...(run.sessionIds === undefined || run.sessionIds.length === 0 ? [] : [['Sessions', run.sessionIds.join(', ')] as const]),
        ]} />
      </div>
    </Card>
  );
}

function BusEventCard({ event }: { event: BusEvent }) {
  return (
    <Card label={`bus event ${event.eventId}`}>
      <div>
        <strong>#{event.sequence} {event.type}</strong>{' '}
        <Muted>{whenIso(event.occurredAt)}</Muted>
        {event.context?.automatonClass !== undefined && <Muted> · {event.context.automatonClass}</Muted>}
        {event.context?.runId !== undefined && <Muted> · run {event.context.runId}</Muted>}
      </div>
      {event.finding !== undefined && <FindingBody finding={event.finding} />}
      {event.relation !== undefined && (
        <div style={{ marginTop: 4 }}>
          <Badge tone="info">{event.relation.kind}</Badge>
          <Muted>target {event.relation.targetEventId} · {event.relation.reason}</Muted>
          {event.relation.replacement !== undefined && <FindingBody finding={event.relation.replacement} />}
        </div>
      )}
    </Card>
  );
}

function CurrentFindingCard({ item }: { item: BusCurrentFinding }) {
  return (
    <Card label={`finding ${item.eventId}`}>
      <div>
        <strong>#{item.sequence}</strong>{' '}
        <Muted>{whenIso(item.occurredAt)}{item.context?.automatonClass === undefined ? '' : ` · ${item.context.automatonClass}`}{item.context?.runId === undefined ? '' : ` · run ${item.context.runId}`}</Muted>
      </div>
      <FindingBody finding={item.finding} />
    </Card>
  );
}

function LessonCard({ group }: { group: AutomataLessonGroup }) {
  return (
    <Card label={`lesson ${group.groupId}`}>
      <div>
        <strong>{group.lessonCode}</strong>{' '}
        <Badge tone={statusTone(group.evidenceQuality)}>{group.evidenceQuality}</Badge>
        <Badge tone="muted">{group.support}</Badge>
        {group.contradiction?.present === true && <Badge tone="warn">contradiction</Badge>}
        {group.inferenceOnly === true && <Badge tone="info">candidate pattern</Badge>}
      </div>
      <Muted>
        {group.automatonClass} · tool {group.toolName} · {group.failureCategory} · {group.sourceCount} source findings
      </Muted>
    </Card>
  );
}

export function AutomataScreen({ garden }: { garden: Garden }) {
  const [classId, setClassId] = useState('');
  const [status, setStatus] = useState('');
  const [runOffset, setRunOffset] = useState(0);
  const [inspect, setInspect] = useState<string | null>(null);
  const [busTab, setBusTab] = useState<BusTab>('events');
  const [verificationStatus, setVerificationStatus] = useState('');
  const [busOffset, setBusOffset] = useState(0);

  const isDefaultQuery = classId === '' && status === '' && runOffset === 0 && verificationStatus === '' && busOffset === 0;
  const target = isDefaultQuery
    ? path.automata(inspect)
    : path.automata({
      classId: classId === '' ? null : classId,
      status: status === '' ? null : status,
      limit: RUN_PAGE_SIZE,
      runOffset,
      busRunId: inspect,
      busClassId: inspect === null && classId !== '' ? classId : null,
      verificationStatus: verificationStatus === '' ? null : verificationStatus,
      busLimit: BUS_PAGE_SIZE,
      busOffset,
    });
  const automata = useLoad<Automata>(garden.rest, target, garden.scopeKey);

  const selectClass = (next: string) => {
    setClassId(next);
    setInspect(null);
    setRunOffset(0);
    setBusOffset(0);
  };

  return (
    <Show loaded={automata}>
      {(a) => {
        const healthMap = new Map((a.coverage?.classes ?? []).map((c) => [c.automatonClass, c]));
        const totalRuns = (a.coverage?.classes ?? []).reduce((sum, c) => sum + c.runs.total, 0);
        const failedRuns = (a.coverage?.classes ?? []).reduce((sum, c) => sum + c.runs.failed, 0);
        const degradedClasses = (a.coverage?.classes ?? []).filter((c) => c.health === 'degraded').length;
        const busHealth = a.bus?.health;
        const currentFindings = a.bus?.currentFindings ?? [];
        const corrections = a.bus?.correctionHistory ?? [];
        const lessons = a.lessons;

        return (
          <>
            <StatGrid items={[
              ['Bus condition', busHealth?.condition ?? (a.bus?.available ? 'available' : 'unavailable'), statusTone(busHealth?.condition)],
              ['Bus freshness', busHealth?.freshness ?? '—', statusTone(busHealth?.freshness)],
              ['Pending index', busHealth?.pendingIndexCount === undefined ? '—' : String(busHealth.pendingIndexCount), (busHealth?.pendingIndexCount ?? 0) > 0 ? 'warn' : 'ok'],
              ['Window runs', a.coverage?.available ? `${totalRuns} total (${failedRuns} failed)` : String(a.runs.length), failedRuns > 0 ? 'warn' : 'ok'],
              ['Degraded classes', String(degradedClasses), degradedClasses > 0 ? 'danger' : 'ok'],
              ['Wired coverage', a.coverage?.eligibleCount !== undefined && a.coverage.wiredCount !== undefined ? `${a.coverage.wiredCount} / ${a.coverage.eligibleCount}` : `${a.classes.length} classes`, 'info'],
            ]} />

            {busHealth !== undefined && (
              <Section title="Bus health">
                <Facts rows={[
                  ['Condition', <><Badge tone={statusTone(busHealth.condition)}>{busHealth.condition}</Badge><Badge tone={statusTone(busHealth.freshness)}>{busHealth.freshness}</Badge></>],
                  ...(busHealth.degradationReasons === undefined || busHealth.degradationReasons.length === 0 ? [] : [['Degradation reasons', <>{busHealth.degradationReasons.map((r) => <Badge key={r} tone="danger">{r}</Badge>)}</>] as const]),
                  ...(busHealth.indexState === undefined ? [] : [['Index state', `${busHealth.indexState}${busHealth.reindexState === undefined ? '' : ` · reindex ${busHealth.reindexState}`}`] as const]),
                  ...(busHealth.lastEventAt === undefined ? [] : [['Last bus event', whenIso(busHealth.lastEventAt)] as const]),
                  ...(busHealth.oldestPendingAt === undefined ? [] : [['Oldest pending index', whenIso(busHealth.oldestPendingAt)] as const]),
                  ...(busHealth.lastIndexFailureAt === undefined ? [] : [['Last index failure', whenIso(busHealth.lastIndexFailureAt)] as const]),
                ]} />
              </Section>
            )}

            <Section title="Classes">
              {a.classes.length === 0 ? <Empty what="automata" /> : (
                <>
                  {a.classes.map((c) => (
                    <CoverageRow
                      key={c.id}
                      id={c.id}
                      workerKind={c.workerKind}
                      trigger={c.trigger}
                      busEligibility={c.busEligibility}
                      seen={healthMap.get(c.id)}
                      activeClass={classId}
                      onSelectClass={selectClass}
                    />
                  ))}
                </>
              )}
            </Section>

            <Section title="Recent runs">
              <FilterBar>
                <label>
                  <Muted>Class </Muted>
                  <select aria-label="Filter runs by class" style={controlStyle} value={classId} onChange={(e) => selectClass(e.target.value)}>
                    <option value="">All classes</option>
                    {a.classes.map((c) => <option key={c.id} value={c.id}>{c.id}</option>)}
                  </select>
                </label>
                {RUN_STATUSES.map((st) => (
                  <Chip key={st || 'all'} active={status === st} onClick={() => { setStatus(st); setRunOffset(0); }}>
                    {st === '' ? 'All statuses' : st}
                  </Chip>
                ))}
                {(classId !== '' || status !== '' || inspect !== null) && (
                  <button type="button" style={controlStyle} onClick={() => { setClassId(''); setStatus(''); setInspect(null); setRunOffset(0); setBusOffset(0); }}>
                    Reset filters
                  </button>
                )}
              </FilterBar>
              {a.runs.length === 0 ? <Empty what="runs" /> : (
                <>
                  {a.runs.map((run) => (
                    <RunCard
                      key={run.runId}
                      run={run}
                      inspected={inspect === run.runId}
                      onToggleInspect={() => {
                        setInspect(inspect === run.runId ? null : run.runId);
                        setBusOffset(0);
                      }}
                    />
                  ))}
                </>
              )}
              {(runOffset > 0 || a.runPage?.hasMore === true) && (
                <FilterBar>
                  <button type="button" style={controlStyle} disabled={runOffset === 0} onClick={() => setRunOffset(Math.max(0, runOffset - RUN_PAGE_SIZE))}>Previous runs</button>
                  <Muted>offset {runOffset}</Muted>
                  <button type="button" style={controlStyle} disabled={a.runPage?.hasMore !== true} onClick={() => setRunOffset(runOffset + RUN_PAGE_SIZE)}>Next runs</button>
                </FilterBar>
              )}
            </Section>

            <Section title={inspect !== null ? `Bus events of run ${inspect}` : classId !== '' ? `Bus (${classId})` : 'Bus'}>
              {a.bus === null || !a.bus.available ? <Empty what="bus" /> : (
                <>
                  <FilterBar>
                    <Chip active={busTab === 'events'} onClick={() => setBusTab('events')}>Events ({a.bus.events.length})</Chip>
                    <Chip active={busTab === 'findings'} onClick={() => setBusTab('findings')}>Current findings ({currentFindings.length})</Chip>
                    <Chip active={busTab === 'corrections'} onClick={() => setBusTab('corrections')}>Corrections ({corrections.length})</Chip>
                    <Chip active={busTab === 'lessons'} onClick={() => setBusTab('lessons')}>Lessons ({lessons?.groups.length ?? 0})</Chip>
                    {busTab !== 'lessons' && (
                      <select
                        aria-label="Filter bus by verification status"
                        style={controlStyle}
                        value={verificationStatus}
                        onChange={(e) => { setVerificationStatus(e.target.value); setBusOffset(0); }}
                      >
                        {VERIFICATION_STATUSES.map((v) => <option key={v || 'all'} value={v}>{v === '' ? 'All verification' : v}</option>)}
                      </select>
                    )}
                  </FilterBar>

                  {busTab === 'events' && (
                    a.bus.events.length === 0 ? <Empty what="bus events" /> : a.bus.events.map((event) => <BusEventCard key={event.eventId} event={event} />)
                  )}

                  {busTab === 'findings' && (
                    currentFindings.length === 0 ? <Empty what="current findings" /> : currentFindings.map((item) => <CurrentFindingCard key={item.eventId} item={item} />)
                  )}

                  {busTab === 'corrections' && (
                    corrections.length === 0 ? <Empty what="corrections" /> : corrections.map((item, idx) => (
                      <Card key={item.eventId ?? `corr-${idx}`}>
                        <Badge tone="info">{item.kind ?? 'disposition'}</Badge>
                        <Muted>{item.targetEventId ?? ''} · {whenIso(item.occurredAt)}</Muted>
                        {item.reason !== undefined && <div>{item.reason}</div>}
                      </Card>
                    ))
                  )}

                  {busTab === 'lessons' && (
                    lessons === undefined || !lessons.available ? <Empty what="lessons" /> : (
                      <>
                        <p><Muted>Condition: {lessons.condition} · {lessons.sourceFindingCount} source findings (candidate patterns, not verified defects)</Muted></p>
                        {lessons.groups.length === 0 ? <Empty what="lesson groups" /> : lessons.groups.map((group) => <LessonCard key={group.groupId} group={group} />)}
                      </>
                    )
                  )}

                  {busTab === 'events' && (busOffset > 0 || a.bus.page?.hasMore === true) && (
                    <FilterBar>
                      <button type="button" style={controlStyle} disabled={busOffset === 0} onClick={() => setBusOffset(Math.max(0, busOffset - BUS_PAGE_SIZE))}>Previous events</button>
                      <Muted>offset {busOffset}</Muted>
                      <button type="button" style={controlStyle} disabled={a.bus.page?.hasMore !== true} onClick={() => setBusOffset(busOffset + BUS_PAGE_SIZE)}>Next events</button>
                    </FilterBar>
                  )}
                </>
              )}
            </Section>
          </>
        );
      }}
    </Show>
  );
}
