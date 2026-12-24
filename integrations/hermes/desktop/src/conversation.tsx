/**
 * Shared conversation and turn drill-down views used by both the Sessions
 * screen and the Inner life screen's free-time session audit.
 */
import { useState } from 'react';
import { path, type Garden, type SessionMessages, type Turn, type TurnDetail } from './api.ts';
import { Badge, Card, Empty, Facts, Muted, Section, Show, clip, controlStyle, statusTone, useLoad, when } from './ui.tsx';

export function TurnList({ turns }: { turns: readonly Turn[] }) {
  if (turns.length === 0) return <Empty what="turns" />;
  return (
    <>
      {turns.map((turn, index) => (
        <Card key={`${turn.timestamp}-${index}`}>
          <Muted>{turn.authorName ?? turn.role} · {when(turn.timestamp)}</Muted>
          <div style={{ whiteSpace: 'pre-wrap' }}>{clip(turn.content)}</div>
        </Card>
      ))}
    </>
  );
}

/** One turn's detail: the prompt it ran with, the memories it recalled and wrote, and the tools it used. */
export function TurnDetailView({ garden, conversationKey, turnId }: { garden: Garden; conversationKey: string; turnId: string }) {
  const detail = useLoad<TurnDetail>(garden.rest, path.sessionTurn(conversationKey, turnId), garden.scopeKey);
  return (
    <Show loaded={detail}>
      {({ turn }) => (
        <Facts rows={[
          ['Status', <Badge tone={statusTone(turn.record.status)}>{turn.record.status}</Badge>],
          ['Prompt', [turn.record.versionPointers?.model, turn.record.versionPointers?.promptMode, turn.record.versionPointers?.promptHash].filter((v) => v !== undefined).join(' · ') || '—'],
          ['Memories recalled', turn.retrievals.length === 0 ? 'none' : turn.retrievals.map((r) => `${r.count}${r.retrievalSource === undefined ? '' : ` (${r.retrievalSource})`}`).join(', ')],
          ['Memories written', String(turn.record.extractedMemoryIds.length)],
          ['Tools', turn.record.toolCalls.length === 0 ? 'none' : turn.record.toolCalls.map((t) => `${t.toolName}${t.outcome === undefined ? '' : ` (${t.outcome})`}`).join(', ')],
        ]} />
      )}
    </Show>
  );
}

export function Conversation({ garden, conversationKey }: { garden: Garden; conversationKey: string }) {
  const messages = useLoad<SessionMessages>(garden.rest, path.sessionMessages(conversationKey), garden.scopeKey);
  const [turnId, setTurnId] = useState<string | null>(null);
  return (
    <Show loaded={messages}>
      {(m) => (
        <>
          <Section title="Turns">
            {m.turns.length === 0 ? <Empty what="recorded turns" /> : m.turns.map(({ record }) => (
              <Card key={record.turnId} label={`turn ${record.turnId}`}>
                <button type="button" style={controlStyle} onClick={() => setTurnId(turnId === record.turnId ? null : record.turnId)}>{when(record.startedAt)}</button>{' '}
                <Badge tone={statusTone(record.status)}>{record.status}</Badge>
                <div style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{clip(record.userMessage?.content ?? '', 160)}</div>
                {turnId === record.turnId && <TurnDetailView garden={garden} conversationKey={conversationKey} turnId={record.turnId} />}
              </Card>
            ))}
          </Section>
          <Section title="Messages"><TurnList turns={m.messages} /></Section>
        </>
      )}
    </Show>
  );
}
