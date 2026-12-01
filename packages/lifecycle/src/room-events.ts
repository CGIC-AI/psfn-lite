import { createHash } from 'node:crypto';
import type { RoomObservations } from './companion.ts';
import { conflict, ok, type Result } from './mcp.ts';

export interface RoomScope {
  readonly hermesInstallId: string;
  readonly roomId: string;
}

export interface RoomEvent {
  readonly eventId: string;
  readonly sequence: number;
  readonly createdAtMs: number;
  readonly kind: 'message.user' | 'message.member';
  readonly actorId: string;
  readonly text: string;
}

const CONTEXT_EVENTS = 12;
const CONTEXT_CHARS = 16_000;

/** Hermes authenticates room admission and reads committed events. Core owns the group journal. */
export class RoomEventArchive {
  constructor(private readonly companionId: string, private readonly observations: RoomObservations) {}

  private channelId(principal: string, scope: RoomScope): string {
    const namespace = [this.companionId, principal, scope.hermesInstallId, scope.roomId];
    return 'hermes-room:' + createHash('sha256').update(JSON.stringify(namespace)).digest('hex');
  }

  async record(principal: string, event: RoomScope & RoomEvent): Promise<Result<'recorded' | 'replayed'>> {
    const result = await this.observations.record({
      channelId: this.channelId(principal, event),
      sourceMessageId: event.eventId,
      sequence: event.sequence,
      createdAtMs: event.createdAtMs,
      actorId: event.actorId,
      actorKind: event.kind === 'message.user' ? 'human' : 'machine_intelligence',
      text: event.text,
    });
    return result === 'conflict'
      ? conflict('room_event_conflict', 'The event ID or sequence already identifies another published message')
      : ok(result);
  }

  async recent(principal: string, scope: RoomScope): Promise<(RoomEvent & { readonly truncated?: true })[]> {
    const rows = await this.observations.recent(this.channelId(principal, scope), CONTEXT_EVENTS);
    const events: (RoomEvent & { truncated?: true })[] = [];
    let remaining = CONTEXT_CHARS;
    for (let i = rows.length - 1; i >= 0 && remaining > 0; i--) {
      const row = rows[i]!;
      let text = row.text.slice(0, remaining);
      // Keep a clipped UTF-16 pair together when the excerpt ends inside a supplementary character.
      if (text.length < row.text.length && /[\uD800-\uDBFF]$/u.test(text)) text = text.slice(0, -1);
      if (text.length === 0) break;
      events.push({
        eventId: row.sourceMessageId,
        sequence: row.sequence,
        createdAtMs: row.createdAtMs,
        kind: row.actorKind === 'human' ? 'message.user' : 'message.member',
        actorId: row.actorId,
        text,
        ...(text.length < row.text.length ? { truncated: true as const } : {}),
      });
      remaining -= text.length;
    }
    return events.reverse();
  }
}
