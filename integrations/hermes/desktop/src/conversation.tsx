/**
 * Shared conversation and turn drill-down views used by both the Sessions
 * screen and the Inner life screen's free-time session audit.
 *
 * Reads the compact `/api/lite/sessions/:key` projection (avoiding multi-hundred-MB
 * Prompt Loom snapshots on busy sessions) and falls back to `/api/admin/sessions/:key`
 * with `includeTurns=false` on older Lite backends so opening a session never stalls
 * the Hermes plugin host.
 */
import { useState } from 'react';
import { path, type Garden, type SessionMessages, type Turn, type TurnDetail } from './api.ts';
import { Badge, Card, Empty, Facts, Mono, Section, Show, clip, statusTone, useLoad, when } from './ui.tsx';

function isMissingLiteRoute(error: string | null): boolean {
  return error !== null && (error.startsWith('404 ') || error.includes('404 not found'));
}

export function TurnList({ turns }: { turns: readonly Turn[] }) {
  if (turns.length === 0) return <Empty what="turns" />;
  return (
    <>
      {turns.map((turn, index) => (
        <Card key={`${turn.timestamp}-${index}`} accent={turn.role === 'assistant' ? 'ok' : 'muted'}>
          <div className="g-card-header" style={{ marginBottom: 6 }}>
            <div className="g-card-title">
              <Badge tone={turn.role === 'assistant' ? 'ok' : 'info'}>{turn.authorName ?? turn.role}</Badge>
            </div>
            <Mono>{when(turn.timestamp)}</Mono>
          </div>
          <div className="g-prose">{clip(turn.content)}</div>
        </Card>
      ))}
    </>
  );
}

/** One turn's detail: the prompt it ran with, the memories it recalled and wrote, and the tools it used. */
export function TurnDetailView({ garden, conversationKey, turnId }: { garden: Garden; conversationKey: string; turnId: string }) {
  const primary = useLoad<TurnDetail>(garden.rest, path.sessionTurn(conversationKey, turnId), garden.scopeKey);
  const fallback = useLoad<TurnDetail>(
    garden.rest,
    isMissingLiteRoute(primary.error) ? path.sessionTurnLegacy(conversationKey, turnId) : null,
    garden.scopeKey,
  );
  const detail = isMissingLiteRoute(primary.error) ? fallback : primary;
  return (
    <div className="g-detail-well">
      <Show loaded={detail}>
        {({ turn }) => (
          <Facts rows={[
            ['Status', <Badge tone={statusTone(turn.record.status)}>{turn.record.status}</Badge>],
            ['Prompt', <Mono>{[turn.record.versionPointers?.model, turn.record.versionPointers?.promptMode, turn.record.versionPointers?.promptHash].filter((v) => v !== undefined).join(' · ') || '—'}</Mono>],
            ['Memories recalled', turn.retrievals.length === 0 ? 'none' : turn.retrievals.map((r) => `${r.count}${r.retrievalSource === undefined ? '' : ` (${r.retrievalSource})`}`).join(', ')],
            ['Memories written', String(turn.record.extractedMemoryIds.length)],
            ['Tools', turn.record.toolCalls.length === 0 ? 'none' : turn.record.toolCalls.map((t) => `${t.toolName}${t.outcome === undefined ? '' : ` (${t.outcome})`}`).join(', ')],
          ]} />
        )}
      </Show>
    </div>
  );
}

export function Conversation({ garden, conversationKey }: { garden: Garden; conversationKey: string }) {
  const primary = useLoad<SessionMessages>(garden.rest, path.sessionMessages(conversationKey), garden.scopeKey);
  const fallback = useLoad<SessionMessages>(
    garden.rest,
    isMissingLiteRoute(primary.error) ? path.sessionMessagesLegacy(conversationKey) : null,
    garden.scopeKey,
  );
  const messages = isMissingLiteRoute(primary.error) ? fallback : primary;
  const [turnId, setTurnId] = useState<string | null>(null);
  return (
    <div style={{ marginTop: 12 }}>
      <Show loaded={messages}>
        {(m) => (
          <>
            <Section title="Turns" kicker="Recorded provenance">
              {m.turns.length === 0 ? <Empty what="recorded turns" /> : m.turns.map(({ record }) => {
                const open = turnId === record.turnId;
                return (
                  <Card key={record.turnId} label={`turn ${record.turnId}`} accent={statusTone(record.status)} selected={open}>
                    <div className="g-card-header">
                      <div className="g-card-title">
                        <button type="button" className="g-btn" onClick={() => setTurnId(open ? null : record.turnId)}>{when(record.startedAt)}</button>
                        <Badge tone={statusTone(record.status)}>{record.status}</Badge>
                      </div>
                      <Mono>{record.turnId}</Mono>
                    </div>
                    <div className="g-prose" style={{ marginTop: 8 }}>{clip(record.userMessage?.content ?? '', 160)}</div>
                    {open && <TurnDetailView garden={garden} conversationKey={conversationKey} turnId={record.turnId} />}
                  </Card>
                );
              })}
            </Section>
            <Section title="Messages" kicker="Transcript">
              <TurnList turns={m.messages} />
            </Section>
          </>
        )}
      </Show>
    </div>
  );
}
