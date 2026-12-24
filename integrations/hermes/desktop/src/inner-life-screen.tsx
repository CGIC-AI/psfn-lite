/**
 * Inner life, Free Time and Introspection audit screen. Combines live inner
 * state (concerns, focus, emotion, wake window), Free Time auditing (config,
 * rest-silence windows, scheduler tasks, `scheduler.free_time` automata runs,
 * `internal:free-time:*` session turn drill-down, pending scheduled prompts),
 * Introspection & Reflection auditing (companion-owned consent, audit and
 * blind-reviewer settings, landmarks, reflection templates/tasks/runs/journal),
 * and full filterable scheduler status including errors and denied reasons.
 *
 * Gracefully handles older Lite backends whose `/api/lite/inner-life` does not
 * yet include `freeTime`/`introspection`/`reflections` by reading free-time
 * and introspection settings from `/api/lite/settings` when available.
 */
import { useState } from 'react';
import {
  CONCERN_STATUSES,
  path,
  type Automata,
  type BlindReviewerConfigSummary,
  type Concern,
  type Emotion,
  type FocusSnapshot,
  type FreeTimeConfigSummary,
  type Garden,
  type InnerLife,
  type IntrospectionAuditConfigSummary,
  type Overview,
  type SchedulerTask,
  type SessionList,
  type Settings,
} from './api.ts';
import { Conversation } from './conversation.tsx';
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
  Section,
  Show,
  StatGrid,
  clip,
  duration,
  intervalLabel,
  statusTone,
  useLoad,
  useWrite,
  when,
  whenIso,
} from './ui.tsx';

type InnerTab = 'all' | 'free-time' | 'introspection' | 'schedules' | 'concerns';
type ScheduleFilter = 'all' | 'failed' | 'inner' | 'active';

const pad = (n: number) => n.toFixed(2);

function pct(value: number): string {
  const clamped = Math.max(0, Math.min(1, (value + 1) / 2));
  return `${Math.round(clamped * 100)}%`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asBool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asNum(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function fallbackFreeTimeConfig(scheduler: Record<string, unknown> | undefined): FreeTimeConfigSummary | null {
  const ft = asRecord(scheduler?.['freeTime']);
  if (ft === null) return null;
  const qh = asRecord(ft['quietHours']);
  const idle = asRecord(ft['idle']);
  const budget = asRecord(ft['budget']);
  const social = asRecord(scheduler?.['socialAutonomy']);
  const chooser = asRecord(social?.['freeTimeChooser']);
  return {
    enabled: asBool(ft['enabled']),
    minBlockIntervalMinutes: asNum(ft['minBlockIntervalMinutes']),
    maxBlocksPerDay: asNum(ft['maxBlocksPerDay']),
    quietHours: { enabled: asBool(qh?.['enabled']), checkIntervalMs: asNum(qh?.['checkIntervalMs']) },
    idle: { enabled: asBool(idle?.['enabled']), checkIntervalMs: asNum(idle?.['checkIntervalMs']), minIdleMinutes: asNum(idle?.['minIdleMinutes']) },
    maxTurns: asNum(budget?.['maxTurns']),
    chooserEnabled: asBool(chooser?.['enabled']),
  };
}

function fallbackIntrospectionAuditConfig(scheduler: Record<string, unknown> | undefined): IntrospectionAuditConfigSummary | null {
  const audit = asRecord(scheduler?.['introspectionAudit']);
  if (audit === null) return null;
  return {
    enabled: asBool(audit['enabled']),
    intervalMs: asNum(audit['intervalMs']),
    recentSessionLimit: asNum(audit['recentSessionLimit']),
    recentTurnLimit: asNum(audit['recentTurnLimit']),
    maxCandidatesPerRun: asNum(audit['maxCandidatesPerRun']),
    minConfidence: asNum(audit['minConfidence']),
  };
}

function fallbackBlindReviewerConfig(scheduler: Record<string, unknown> | undefined): BlindReviewerConfigSummary | null {
  const reviewer = asRecord(scheduler?.['blindReviewer']);
  if (reviewer === null) return null;
  const maint = asRecord(scheduler?.['backgroundMaintenance']);
  const intervalMs = asNum(reviewer['intervalMs']);
  const maintMs = asNum(maint?.['intervalMs']);
  return {
    enabled: asBool(reviewer['enabled']),
    intervalMs,
    effectiveIntervalMs: Math.max(intervalMs, maintMs),
    maxWorkers: asNum(reviewer['maxWorkers']),
    maxIngestPerRun: asNum(reviewer['maxIngestPerRun']),
    alertMinConfidence: asNum(reviewer['alertMinConfidence']),
  };
}

export function EmotionFacts({ emotion }: { emotion: Emotion | null }) {
  if (emotion === null) return <Empty what="emotion state" />;
  return (
    <>
      <div style={{ marginBottom: 10 }}>
        <div className="g-meter-row">
          <Muted>Valence</Muted>
          <div className="g-meter-track"><div className="g-meter-fill g-meter-fill--moss" style={{ width: pct(emotion.vad.valence) }} /></div>
          <Mono>{pad(emotion.vad.valence)}</Mono>
        </div>
        <div className="g-meter-row">
          <Muted>Arousal</Muted>
          <div className="g-meter-track"><div className="g-meter-fill g-meter-fill--petal" style={{ width: pct(emotion.vad.arousal) }} /></div>
          <Mono>{pad(emotion.vad.arousal)}</Mono>
        </div>
        <div className="g-meter-row">
          <Muted>Dominance</Muted>
          <div className="g-meter-track"><div className="g-meter-fill" style={{ width: pct(emotion.vad.dominance) }} /></div>
          <Mono>{pad(emotion.vad.dominance)}</Mono>
        </div>
      </div>
      <Facts rows={[
        ['Now', `valence ${pad(emotion.vad.valence)}, arousal ${pad(emotion.vad.arousal)}, dominance ${pad(emotion.vad.dominance)}`],
        ['Mood', `valence ${pad(emotion.mood.valence)}, arousal ${pad(emotion.mood.arousal)}, dominance ${pad(emotion.mood.dominance)}`],
        ['Feeling', Object.entries(emotion.discrete).map(([name, value]) => `${name} ${pad(value)}`).join(', ') || '—'],
        ['Confidence', pad(emotion.confidence)],
      ]} />
    </>
  );
}

export function FocusList({ focus }: { focus: readonly FocusSnapshot[] }) {
  if (focus.length === 0) return <Empty what="focus sessions" />;
  return (
    <ul className="g-list">
      {focus.map((f) => (
        <li key={f.focusId}>
          <strong>{f.scope}</strong> <Muted>· since {when(f.startedAt)}</Muted>
        </li>
      ))}
    </ul>
  );
}

function ConcernRow({ garden, concern, onChanged }: { garden: Garden; concern: Concern; onChanged: () => void }) {
  const write = useWrite(garden.rest);
  const [status, setStatus] = useState(concern.status);
  const accent = concern.status === 'resolved' ? 'ok' : concern.priority === 'high' ? 'danger' : 'warn';
  return (
    <Card label={`concern ${concern.id}`} accent={accent}>
      <div className="g-prose">{concern.text}</div>
      <div style={{ marginTop: 8 }}>
        <Badge tone={concern.priority === 'high' ? 'danger' : 'warn'}>{concern.priority}</Badge>
        <Badge tone={statusTone(concern.status)}>{concern.status}</Badge>
        <Muted>{concern.createdAt}</Muted>
      </div>
      <Failure error={write.error} />
      <div className="g-card-actions">
        <button type="button" className="g-btn g-btn--positive" disabled={write.busy || concern.status === 'resolved'} onClick={() => write.run(path.resolveConcern(concern.id), { method: 'POST', body: {} }, onChanged)}>Resolve</button>
        <select aria-label={`status of ${concern.id}`} className="g-select" value={status} onChange={(e) => setStatus(e.target.value)}>
          {CONCERN_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button type="button" className="g-btn" disabled={write.busy || status === concern.status} onClick={() => write.run(path.transitionConcern(concern.id), { method: 'POST', body: { status } }, onChanged)}>Move</button>
      </div>
    </Card>
  );
}

function TaskRow({ task }: { task: SchedulerTask }) {
  const cadenceText = task.intervalMs !== undefined && task.intervalMs > 0
    ? `every ${Math.round(task.intervalMs / 60_000)} min`
    : task.runAt !== undefined
      ? `run at ${when(task.runAt)}`
      : task.type ?? '';
  const hasError = task.lastError !== undefined && task.lastError !== '';
  const accent = hasError || task.lastOutcome === 'failed' ? 'danger' : statusTone(task.state);
  return (
    <Card label={`task ${task.id}`} accent={accent}>
      <div className="g-card-header">
        <div className="g-card-title">
          <strong>{task.name}</strong>
          <Badge tone={statusTone(task.state)}>{task.state}</Badge>
          {task.lastOutcome !== undefined && <Badge tone={statusTone(task.lastOutcome)}>{task.lastOutcome}</Badge>}
        </div>
        <Mono>{task.id}</Mono>
      </div>
      <div style={{ marginTop: 6 }}>
        <Muted>
          {cadenceText === '' ? '' : `${cadenceText} · `}
          last run {when(task.lastRunAt)}
          {task.lastFinishedAt === undefined ? '' : ` · finished ${when(task.lastFinishedAt)} (${duration(task.lastRunAt, task.lastFinishedAt)})`}
        </Muted>
      </div>
      {hasError && (
        <div style={{ marginTop: 8 }}>
          <Badge tone="danger">error</Badge>
          <span>{task.lastError}</span>{' '}
          <Muted>{when(task.lastErrorAt)}</Muted>
        </div>
      )}
      {task.lastDeniedReason !== undefined && task.lastDeniedReason !== '' && (
        <div style={{ marginTop: 6 }}>
          <Badge tone="warn">denied</Badge>
          <span>{task.lastDeniedReason}</span>
        </div>
      )}
    </Card>
  );
}

function AutomatonRunSummarySection({
  title,
  kicker,
  automatonClass,
  garden,
}: {
  title: string;
  kicker: string;
  automatonClass: string;
  garden: Garden;
}) {
  const runs = useLoad<Automata>(
    garden.rest,
    path.automata({ classId: automatonClass, limit: 10, busLimit: 5, busClassId: automatonClass }),
    garden.scopeKey,
  );
  if (runs.error !== null) return <Section title={title} kicker={kicker}><Muted>Not available from backend ({runs.error}).</Muted></Section>;
  if (runs.data === null) {
    return (
      <Section title={title} kicker={kicker}>
        <div className="g-loading">
          <span className="g-loading-dot" aria-hidden="true" />
          <span>Loading…</span>
        </div>
      </Section>
    );
  }
  const cov = runs.data.coverage?.classes.find((c) => c.automatonClass === automatonClass);
  const failures = cov?.failureReasons === undefined ? '' : Object.entries(cov.failureReasons).map(([k, v]) => `${k}: ${v}`).join(', ');
  return (
    <Section
      title={title}
      kicker={kicker}
      right={<button type="button" className="g-btn" onClick={() => garden.navigate('/garden-automata')}>Open full Automata audit</button>}
    >
      {cov !== undefined && (
        <Card accent={statusTone(cov.health)}>
          <div className="g-card-title">
            <Badge tone={statusTone(cov.health)}>{cov.health}</Badge>
            <Muted>
              window: {cov.runs.total} total, {cov.runs.completed ?? 0} completed, {cov.runs.failed} failed, {cov.runs.active} active
              {failures === '' ? '' : ` · failures: ${failures}`}
            </Muted>
          </div>
        </Card>
      )}
      {runs.data.runs.length === 0 ? <Empty what={`${automatonClass} runs`} /> : runs.data.runs.map((run) => (
        <Card key={run.runId} label={`audit run ${run.runId}`} accent={statusTone(run.status)}>
          <div className="g-card-header">
            <div className="g-card-title">
              <strong>{run.taskLabel ?? run.automatonClass}</strong>
              <Badge tone={statusTone(run.status)}>{run.status}</Badge>
              {run.outcome !== undefined && <Badge tone="info">{run.outcome}</Badge>}
            </div>
            <Muted>{when(run.startedAtMs ?? run.createdAtMs)} ({duration(run.startedAtMs ?? run.createdAtMs, run.finishedAtMs)})</Muted>
          </div>
          {run.statusReason !== undefined && <div style={{ marginTop: 4 }}><Muted>reason: <Mono>{run.statusReason}</Mono></Muted></div>}
        </Card>
      ))}
    </Section>
  );
}

function FreeTimeSessions({ garden }: { garden: Garden }) {
  const sessions = useLoad<SessionList>(garden.rest, path.sessions, garden.scopeKey);
  const [openKey, setOpenKey] = useState<string | null>(null);
  if (sessions.error !== null) return <Muted>Sessions unavailable ({sessions.error}).</Muted>;
  if (sessions.data === null) {
    return (
      <div className="g-loading">
        <span className="g-loading-dot" aria-hidden="true" />
        <span>Loading…</span>
      </div>
    );
  }
  const ftSessions = sessions.data.channels
    .filter((row) => row.channelId.includes('free-time') || row.channelId.includes('reflection'))
    .slice()
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  if (ftSessions.length === 0) return <Empty what="free-time or reflection sessions" />;
  return (
    <>
      {ftSessions.map((row) => {
        const isOpen = openKey === row.channelId;
        return (
          <Card key={row.sessionId} label={`free-time session ${row.channelId}`} accent="info" selected={isOpen} interactive>
            <div className="g-card-header">
              <button type="button" className={isOpen ? 'g-btn g-btn--primary' : 'g-btn'} onClick={() => setOpenKey(isOpen ? null : row.channelId)}>
                {row.channelId}
              </button>
              <Muted>{row.messageCount} messages · last activity {when(row.lastActivityAt)}</Muted>
            </div>
            {isOpen && <Conversation garden={garden} conversationKey={row.channelId} />}
          </Card>
        );
      })}
    </>
  );
}

export function InnerLifeScreen({ garden }: { garden: Garden }) {
  const [tab, setTab] = useState<InnerTab>('all');
  const [taskFilter, setTaskFilter] = useState<ScheduleFilter>('all');
  const inner = useLoad<InnerLife>(garden.rest, path.innerLife, garden.scopeKey);
  const concerns = useLoad<{ concerns: Concern[] }>(garden.rest, path.concerns, garden.scopeKey);
  const schedule = useLoad<Overview['heartbeat']>(garden.rest, path.schedule, garden.scopeKey);
  const needsSettingsFallback = inner.data !== null && inner.data.freeTime === undefined;
  const fallbackSettings = useLoad<Settings>(garden.rest, needsSettingsFallback ? path.settings : null, garden.scopeKey);

  const showFreeTime = tab === 'all' || tab === 'free-time';
  const showIntrospection = tab === 'all' || tab === 'introspection';
  const showSchedules = tab === 'all' || tab === 'schedules';
  const showConcerns = tab === 'all' || tab === 'concerns';

  const ftConfig = inner.data?.freeTime?.config ?? fallbackFreeTimeConfig(fallbackSettings.data?.scheduler);
  const auditConfig = inner.data?.introspection !== undefined
    ? inner.data.introspection.auditConfig
    : fallbackIntrospectionAuditConfig(fallbackSettings.data?.scheduler);
  const reviewerConfig = inner.data?.introspection !== undefined
    ? inner.data.introspection.blindReviewerConfig
    : fallbackBlindReviewerConfig(fallbackSettings.data?.scheduler);

  const allTasks = schedule.data?.tasks ?? [];
  const freeTimeTasks = allTasks.filter((t) => t.id.startsWith('free-time:') || t.id.startsWith('temporal-wakeup:'));
  const reflectionTasks = allTasks.filter((t) => t.id.startsWith('reflection:'));
  const failedTaskCount = allTasks.filter((t) => t.lastOutcome === 'failed' || t.lastError !== undefined).length;
  const filteredTasks = allTasks.filter((t) => {
    if (taskFilter === 'failed') return t.lastOutcome === 'failed' || t.lastError !== undefined;
    if (taskFilter === 'inner') return t.id.startsWith('free-time:') || t.id.startsWith('reflection:') || t.id.startsWith('temporal-wakeup:');
    if (taskFilter === 'active') return t.state === 'active';
    return true;
  });

  return (
    <>
      <FilterBar>
        <Chip active={tab === 'all'} onClick={() => setTab('all')}>All</Chip>
        <Chip active={tab === 'free-time'} onClick={() => setTab('free-time')}>Free time</Chip>
        <Chip active={tab === 'introspection'} onClick={() => setTab('introspection')}>Introspection & reflections</Chip>
        <Chip active={tab === 'schedules'} onClick={() => setTab('schedules')}>Schedules ({allTasks.length}{failedTaskCount > 0 ? `, ${failedTaskCount} failed` : ''})</Chip>
        <Chip active={tab === 'concerns'} onClick={() => setTab('concerns')}>Concerns & state</Chip>
      </FilterBar>

      <Show loaded={inner}>
        {(i) => {
          const rest = i.freeTime?.restSilences;
          const anySilenceActive = rest?.available === true && (rest.quietHours.active || rest.idle.active);
          return (
            <StatGrid items={[
              ['Free time', ftConfig === null ? '—' : (ftConfig.enabled ? (anySilenceActive ? 'silenced' : 'enabled') : 'disabled'), ftConfig === null ? 'muted' : (!ftConfig.enabled ? 'muted' : anySilenceActive ? 'warn' : 'ok')],
              ['Free-time mode', i.executionMode?.freeTime ?? 'in-core', statusTone(i.executionMode?.freeTime ?? 'in-core')],
              ['Automata mode', i.executionMode?.automata ?? 'in-core', statusTone(i.executionMode?.automata ?? 'in-core')],
              ['Introspection consent', `${i.introspectionConsent.enabled ? 'on' : 'off'} (${i.introspectionConsent.status ?? (i.introspectionConsent.enabled ? 'enabled' : 'disabled')})`, i.introspectionConsent.enabled ? 'ok' : 'muted'],
              ['Introspection audit', auditConfig === null ? '—' : (auditConfig.enabled ? 'enabled' : 'disabled'), auditConfig?.enabled === true ? 'ok' : 'warn'],
              ['Failed tasks', String(failedTaskCount), failedTaskCount > 0 ? 'danger' : 'ok'],
            ]} />
          );
        }}
      </Show>

      {showFreeTime && (
        <>
          <Section title="Free time configuration & rest silences" kicker="Autonomous wandering">
            <Show loaded={inner}>
              {(i) => {
                const rest = i.freeTime?.restSilences;
                const anySilenceActive = rest?.available === true && (rest.quietHours.active || rest.idle.active);
                return (
                  <>
                    {ftConfig === null ? (
                      <Empty what="free-time settings" />
                    ) : (
                      <Card accent={!ftConfig.enabled ? 'muted' : anySilenceActive ? 'warn' : 'ok'}>
                        <Facts rows={[
                          ['Enabled', <Badge tone={ftConfig.enabled ? 'ok' : 'muted'}>{ftConfig.enabled ? 'enabled' : 'disabled'}</Badge>],
                          ['Execution lane', <Badge tone={statusTone(i.executionMode?.freeTime ?? 'in-core')}>{i.executionMode?.freeTime ?? 'in-core'}</Badge>],
                          ['Chooser', <Badge tone={ftConfig.chooserEnabled ? 'ok' : 'muted'}>{ftConfig.chooserEnabled ? 'enabled' : 'disabled'}</Badge>],
                          ['Quiet hours lane', `${ftConfig.quietHours.enabled ? 'on' : 'off'} · check every ${intervalLabel(ftConfig.quietHours.checkIntervalMs)}`],
                          ['Idle lane', `${ftConfig.idle.enabled ? 'on' : 'off'} · min idle ${ftConfig.idle.minIdleMinutes} min · check every ${intervalLabel(ftConfig.idle.checkIntervalMs)}`],
                          ['Pacing & budget', `min ${ftConfig.minBlockIntervalMinutes} min between blocks · max ${ftConfig.maxBlocksPerDay}/day · max ${ftConfig.maxTurns} turns/block`],
                        ]} />
                        <div className="g-detail-well">
                          {i.freeTime === undefined ? (
                            <Muted>Rest-silence state and pending scheduled prompts require the updated Lite Garden backend.</Muted>
                          ) : !i.freeTime.restSilences.available ? (
                            <Failure error={`Rest-silence store unavailable: ${i.freeTime.restSilences.error}`} />
                          ) : (
                            <Facts rows={[
                              ['Quiet-hours rest silence', i.freeTime.restSilences.quietHours.silencedUntilMs === null
                                ? 'none'
                                : <><Badge tone={i.freeTime.restSilences.quietHours.active ? 'warn' : 'muted'}>{i.freeTime.restSilences.quietHours.active ? 'active' : 'expired'}</Badge> until {when(i.freeTime.restSilences.quietHours.silencedUntilMs)}</>],
                              ['Idle rest silence', i.freeTime.restSilences.idle.silencedUntilMs === null
                                ? 'none'
                                : <><Badge tone={i.freeTime.restSilences.idle.active ? 'warn' : 'muted'}>{i.freeTime.restSilences.idle.active ? 'active' : 'expired'}</Badge> until {when(i.freeTime.restSilences.idle.silencedUntilMs)}</>],
                            ]} />
                          )}
                        </div>
                      </Card>
                    )}
                    {i.freeTime !== undefined && (
                      <div style={{ marginTop: 10 }}>
                        {!i.freeTime.scheduledPrompts.available ? (
                          <Failure error={`Scheduled prompts unavailable: ${i.freeTime.scheduledPrompts.error ?? 'error'}`} />
                        ) : i.freeTime.scheduledPrompts.pending.length > 0 && (
                          <>
                            <div className="g-kicker" style={{ marginBottom: 6 }}>Pending scheduled prompts ({i.freeTime.scheduledPrompts.pending.length})</div>
                            {i.freeTime.scheduledPrompts.pending.map((p) => (
                              <Card key={p.id} label={`scheduled prompt ${p.id}`} accent="info">
                                <div className="g-card-header">
                                  <div className="g-card-title">
                                    <strong>{p.name}</strong>
                                    <Badge tone="info">{p.status}</Badge>
                                  </div>
                                  <Muted>run at {whenIso(p.runAt)} · {p.source} · <Mono>{p.channelId}</Mono></Muted>
                                </div>
                              </Card>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                  </>
                );
              }}
            </Show>
          </Section>

          {freeTimeTasks.length > 0 && (
            <Section title="Free-time scheduler tasks" kicker="Scheduler lanes">
              {freeTimeTasks.map((task) => <TaskRow key={task.id} task={task} />)}
            </Section>
          )}

          <AutomatonRunSummarySection title="Recent free-time runs (scheduler.free_time)" kicker="Automata ledger" automatonClass="scheduler.free_time" garden={garden} />

          <Section title="Free-time & reflection sessions" kicker="Session transcripts">
            <FreeTimeSessions garden={garden} />
          </Section>
        </>
      )}

      {showIntrospection && (
        <>
          <Section title="Introspection consent & audit" kicker="Self-examination">
            <Show loaded={inner}>
              {(i) => (
                <>
                  <Card accent={i.introspectionConsent.enabled ? 'info' : 'muted'}>
                    <Facts rows={[
                      ['Introspection', `${i.introspectionConsent.enabled ? 'on' : 'off'} (${i.introspectionConsent.status ?? (i.introspectionConsent.enabled ? 'enabled' : 'disabled')})`],
                      ...(i.introspectionConsent.revision === undefined ? [] : [['Consent revision', `rev ${i.introspectionConsent.revision} · ${whenIso(i.introspectionConsent.createdAt)}`] as const]),
                      ...(i.introspectionConsent.reason === undefined ? [] : [['Consent reason', i.introspectionConsent.reason] as const]),
                      ['Allowed public spaces', (i.introspectionConsent.allowedPublicChannelIds ?? []).join(', ') || 'none'],
                      ['Audit lane', auditConfig === null ? '—' : (
                        <>
                          <Badge tone={auditConfig.enabled ? 'ok' : 'warn'}>{auditConfig.enabled ? 'enabled' : 'disabled'}</Badge>
                          every {intervalLabel(auditConfig.intervalMs)} · min confidence {pad(auditConfig.minConfidence)} · max {auditConfig.maxCandidatesPerRun} candidates/run
                        </>
                      )],
                      ['Blind reviewer', reviewerConfig === null ? '—' : (
                        <>
                          <Badge tone={reviewerConfig.enabled ? 'ok' : 'muted'}>{reviewerConfig.enabled ? 'enabled' : 'disabled'}</Badge>
                          configured {intervalLabel(reviewerConfig.intervalMs)} (effective {intervalLabel(reviewerConfig.effectiveIntervalMs)}) · alert ≥ {pad(reviewerConfig.alertMinConfidence)}
                        </>
                      )],
                    ]} />
                    <p style={{ margin: '10px 0 0' }}><Muted>Introspection consent is read-only here: only the companion may change its own consent.</Muted></p>
                  </Card>
                  {i.introspection !== undefined && (
                    <div style={{ marginTop: 10 }}>
                      {!i.introspection.landmarks.available ? (
                        <Failure error={`Introspection landmarks unavailable: ${i.introspection.landmarks.error ?? 'error'}`} />
                      ) : i.introspection.landmarks.items.length === 0 ? (
                        <Empty what="introspection landmarks" />
                      ) : i.introspection.landmarks.items.map((landmark) => (
                        <Card key={landmark.id} label={`landmark ${landmark.id}`} accent="info">
                          <div className="g-card-header">
                            <div className="g-card-title">
                              <strong>{landmark.divergenceType}</strong>
                              <Badge tone="info">confidence {pad(landmark.confidence)}</Badge>
                            </div>
                            <Muted>{whenIso(landmark.occurredAt)} · <Mono>{landmark.channelId}</Mono> · consent rev {landmark.consentRevision}</Muted>
                          </div>
                          <div className="g-prose" style={{ marginTop: 8 }}>{clip(landmark.observation, 320)}</div>
                          <div className="g-quote"><Muted>Companion reflection: </Muted>{clip(landmark.companionReflection, 320)}</div>
                        </Card>
                      ))}
                    </div>
                  )}
                </>
              )}
            </Show>
          </Section>

          <AutomatonRunSummarySection title="Recent reflection runs (scheduler.reflection)" kicker="Automata ledger" automatonClass="scheduler.reflection" garden={garden} />

          <Section title="Reflection journal & templates" kicker="The Journal">
            <Show loaded={schedule}>
              {(h) => (
                <>
                  {h.reflections.length === 0 ? <Empty what="reflection templates" /> : (
                    <ul className="g-list" style={{ marginBottom: 10 }}>
                      {h.reflections.map((r) => (
                        <li key={r.id}>
                          <strong>{r.name}</strong>{' '}
                          <Badge tone={r.enabled ? 'ok' : 'muted'}>{r.enabled ? 'on' : 'off'}</Badge>
                          <Muted>reflection{r.mode === undefined ? '' : ` · ${r.mode}`}</Muted>
                        </li>
                      ))}
                    </ul>
                  )}
                  {reflectionTasks.map((task) => <TaskRow key={task.id} task={task} />)}
                </>
              )}
            </Show>
            {inner.data?.reflections !== undefined && (
              <div style={{ marginTop: 10 }}>
                {!inner.data.reflections.journal.available ? (
                  <Failure error={`Reflection journal unavailable: ${inner.data.reflections.journal.error ?? 'error'}`} />
                ) : inner.data.reflections.journal.entries.length === 0 ? (
                  <Empty what="reflection journal entries" />
                ) : inner.data.reflections.journal.entries.map((entry) => (
                  <Card key={entry.id} label={`reflection ${entry.id}`} accent="info">
                    <div className="g-card-header">
                      <div className="g-card-title">
                        <strong>{entry.templateName ?? entry.kind}</strong>
                        <Badge tone="info">{entry.kind}</Badge>
                        {entry.mode !== undefined && <Badge tone="muted">{entry.mode}</Badge>}
                      </div>
                      <Muted>{whenIso(entry.occurredAt)} · {entry.executionSource ?? entry.initiatorSurface}</Muted>
                    </div>
                    {entry.reason !== undefined && <div style={{ marginTop: 4 }}><Muted>reason: {entry.reason}</Muted></div>}
                    {entry.reflection !== undefined && <div className="g-quote">{clip(entry.reflection, 320)}</div>}
                  </Card>
                ))}
              </div>
            )}
          </Section>
        </>
      )}

      {showConcerns && (
        <>
          <Section title="Concerns" kicker="Intention">
            <Show loaded={concerns}>
              {(c) => c.concerns.length === 0 ? <Empty what="concerns" /> : c.concerns.map((concern) => <ConcernRow key={concern.id} garden={garden} concern={concern} onChanged={concerns.reload} />)}
            </Show>
          </Section>
          <Show loaded={inner}>
            {(i) => (
              <div className="g-split">
                <div>
                  <Section title="Focus" kicker="Attention"><FocusList focus={i.focus} /></Section>
                  <Section title="Rhythm" kicker="Temporal posture">
                    <Card accent="ok">
                      <Facts rows={[
                        ['Introspection', `${i.introspectionConsent.enabled ? 'on' : 'off'} (${i.introspectionConsent.status ?? (i.introspectionConsent.enabled ? 'enabled' : 'disabled')})`],
                        ['Wake window', i.wakeWindow === null ? '—' : `${i.wakeWindow.effective.localTime} ${i.wakeWindow.timeZone} (${i.wakeWindow.timingMode}, ${i.wakeWindow.source})`],
                      ]} />
                    </Card>
                  </Section>
                </div>
                <div>
                  <Section title="Emotion" kicker="Affective state">
                    <Card accent="info">
                      <EmotionFacts emotion={i.emotion} />
                    </Card>
                  </Section>
                </div>
              </div>
            )}
          </Show>
        </>
      )}

      {showSchedules && (
        <Section title="Schedules and heartbeat" kicker="The Rhythms">
          <FilterBar>
            <Chip active={taskFilter === 'all'} onClick={() => setTaskFilter('all')}>All ({allTasks.length})</Chip>
            <Chip active={taskFilter === 'failed'} onClick={() => setTaskFilter('failed')}>Failed ({failedTaskCount})</Chip>
            <Chip active={taskFilter === 'inner'} onClick={() => setTaskFilter('inner')}>Free time & reflection</Chip>
            <Chip active={taskFilter === 'active'} onClick={() => setTaskFilter('active')}>Active</Chip>
          </FilterBar>
          <Show loaded={schedule}>
            {(h) => (
              <>
                {filteredTasks.length === 0 ? <Empty what="scheduled tasks" /> : filteredTasks.map((task) => <TaskRow key={task.id} task={task} />)}
                {h.reflections.length > 0 && (
                  <ul className="g-list" style={{ marginTop: 10 }}>
                    {h.reflections.map((r) => (
                      <li key={r.id}>
                        <strong>{r.name}</strong>{' '}
                        <Badge tone={r.enabled ? 'ok' : 'muted'}>{r.enabled ? 'on' : 'off'}</Badge>
                        <Muted>reflection{r.mode === undefined ? '' : ` · ${r.mode}`}</Muted>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </Show>
        </Section>
      )}
    </>
  );
}
