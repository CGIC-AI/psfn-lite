/**
 * Single-pass batch TurnRecord verifier for lifecycle compaction checkpoints.
 *
 * `SessionManager.findUniqueSourceRecordedTurn` scans every segment of
 * `_turn_records/<channel>*.jsonl` per turn id (~500 ms per turn on a 67 MB
 * channel file, so a 240-turn session would exceed the HTTP checkpoint
 * timeout). This verifier scans the channel's active and rotated segments once
 * per checkpoint, checking every line for duplicates while only JSON-parsing
 * the requested turns, then verifies tombstone and owner-session eligibility.
 * Any unexpected line shape, duplicate, tombstone, missing owner, or rotation
 * race falls back to `findUniqueSourceRecordedTurn` so core's fail-closed
 * fences and error contracts always govern.
 */
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface RecordedTurnCheckpointVerifierOptions {
  readonly turnRecordsDir: string;
  readonly findUniqueSourceRecordedTurn: (channelId: string, turnId: string) => Promise<unknown>;
  readonly isJournalTurnTombstoned: (channelId: string, turnId: string) => boolean;
  readonly hasOwnerSession: (sessionId: string) => boolean;
}

const STREAM_CHUNK_BYTES = 256 * 1024;
const PREFIX_INSPECT_BYTES = 256;
const ROTATION_RETRIES = 3;
const TURN_ID_PREFIX = /^\{"(?:schemaVersion":\d+,")?turnId":"([^"]+)"/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Matches donor `sanitizeChannelId` (`@cgic/psfn-core` session store). */
export function sanitizeTurnRecordChannelId(channelId: string): string {
  return channelId.replace(/[^a-zA-Z0-9._-]/g, (ch) => encodeURIComponent(ch));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface SegmentFile {
  readonly path: string;
  readonly identity: string;
}

function listChannelSegments(turnRecordsDir: string, channelId: string): SegmentFile[] {
  const sanitized = sanitizeTurnRecordChannelId(channelId);
  let entries: string[];
  try {
    entries = readdirSync(turnRecordsDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const activeName = `${sanitized}.jsonl`;
  const rotatedPattern = new RegExp(`^${escapeRegExp(sanitized)}\\.(\\d+)\\.jsonl$`);
  const rotated: { name: string; num: number }[] = [];
  let hasActive = false;
  for (const name of entries) {
    if (name === activeName) {
      hasActive = true;
      continue;
    }
    const match = rotatedPattern.exec(name);
    if (match !== null) rotated.push({ name, num: Number(match[1]) });
  }
  rotated.sort((a, b) => b.num - a.num);
  const orderedNames = [...(hasActive ? [activeName] : []), ...rotated.map((item) => item.name)];
  const seenIdentities = new Set<string>();
  const segments: SegmentFile[] = [];
  for (const name of orderedNames) {
    const path = join(turnRecordsDir, name);
    let stats;
    try {
      stats = statSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (stats.size === 0) continue;
    const identity = `${stats.dev}:${stats.ino}`;
    if (seenIdentities.has(identity)) continue;
    seenIdentities.add(identity);
    segments.push({ path, identity });
  }
  return segments;
}

interface ScanOutcome {
  readonly kind: 'scanned';
  readonly counts: Map<string, number>;
  readonly owners: Map<string, string>;
  readonly fallbackTurns: Set<string>;
}

type SinglePassResult = ScanOutcome | { readonly kind: 'fallback_all' };

function prefixString(parts: readonly Buffer[]): string {
  if (parts.length === 0) return '';
  const collected: Buffer[] = [];
  let remaining = PREFIX_INSPECT_BYTES;
  for (const part of parts) {
    if (remaining <= 0) break;
    if (part.length <= remaining) {
      collected.push(part);
      remaining -= part.length;
    } else {
      collected.push(part.subarray(0, remaining));
      remaining = 0;
    }
  }
  const combined = collected.length === 1 ? collected[0]! : Buffer.concat(collected);
  return combined.toString('utf8').trimStart();
}

function isWhitespaceOnly(parts: readonly Buffer[]): boolean {
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 1) {
      const b = part[i]!;
      if (b !== 0x20 && b !== 0x09 && b !== 0x0d && b !== 0x0a) return false;
    }
  }
  return true;
}

async function scanSegment(
  path: string,
  channelId: string,
  wanted: ReadonlySet<string>,
  counts: Map<string, number>,
  owners: Map<string, string>,
  fallbackTurns: Set<string>,
): Promise<boolean> {
  let parts: Buffer[] = [];
  const finishLine = (): boolean => {
    const current = parts;
    parts = [];
    if (current.length === 0 || isWhitespaceOnly(current)) return true;
    const match = TURN_ID_PREFIX.exec(prefixString(current));
    if (match === null) return false;
    const turnId = match[1]!;
    if (!wanted.has(turnId)) return true;
    const nextCount = (counts.get(turnId) ?? 0) + 1;
    counts.set(turnId, nextCount);
    if (nextCount > 1) {
      fallbackTurns.add(turnId);
      return true;
    }
    try {
      const raw = (current.length === 1 ? current[0]! : Buffer.concat(current)).toString('utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed) || parsed['turnId'] !== turnId || parsed['channelId'] !== channelId) {
        fallbackTurns.add(turnId);
        return true;
      }
      const rawSession = parsed['sessionId'];
      const ownerSessionId = typeof rawSession === 'string' && rawSession.trim().length > 0 ? rawSession.trim() : channelId;
      owners.set(turnId, ownerSessionId);
    } catch {
      fallbackTurns.add(turnId);
    }
    return true;
  };

  const stream = createReadStream(path, { highWaterMark: STREAM_CHUNK_BYTES });
  for await (const rawChunk of stream) {
    const chunk = rawChunk as Buffer;
    let start = 0;
    while (start < chunk.length) {
      const nl = chunk.indexOf(0x0a, start);
      if (nl === -1) {
        parts.push(start === 0 ? chunk : chunk.subarray(start));
        break;
      }
      if (nl > start) parts.push(chunk.subarray(start, nl));
      if (!finishLine()) {
        stream.destroy();
        return false;
      }
      start = nl + 1;
    }
  }
  return finishLine();
}

async function scanChannelSegments(turnRecordsDir: string, channelId: string, wanted: ReadonlySet<string>): Promise<SinglePassResult> {
  for (let attempt = 0; attempt < ROTATION_RETRIES; attempt += 1) {
    const segments = listChannelSegments(turnRecordsDir, channelId);
    if (segments.length === 0) return { kind: 'fallback_all' };
    const counts = new Map<string, number>();
    const owners = new Map<string, string>();
    const fallbackTurns = new Set<string>();
    try {
      let okAll = true;
      for (const segment of segments) {
        if (!(await scanSegment(segment.path, channelId, wanted, counts, owners, fallbackTurns))) {
          okAll = false;
          break;
        }
      }
      if (!okAll) return { kind: 'fallback_all' };
      return { kind: 'scanned', counts, owners, fallbackTurns };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && attempt + 1 < ROTATION_RETRIES) continue;
      return { kind: 'fallback_all' };
    }
  }
  return { kind: 'fallback_all' };
}

/**
 * Verifies a batch of turn ids against `_turn_records` in one streaming pass,
 * preserving exact duplicate, tombstone, and owner-session fail-closed semantics.
 */
export function createRecordedTurnCheckpointVerifier(
  options: RecordedTurnCheckpointVerifierOptions,
): (channelId: string, turnIds: readonly string[]) => Promise<ReadonlySet<string>> {
  const verifyIndividually = async (channelId: string, turnIds: Iterable<string>, verified: Set<string>): Promise<void> => {
    for (const turnId of turnIds) {
      const record = await options.findUniqueSourceRecordedTurn(channelId, turnId);
      if (record !== null) verified.add(turnId);
    }
  };

  return async (channelId, turnIds) => {
    const wanted = new Set(turnIds);
    const verified = new Set<string>();
    if (wanted.size === 0) return verified;

    const scan = await scanChannelSegments(options.turnRecordsDir, channelId, wanted);
    if (scan.kind === 'fallback_all') {
      await verifyIndividually(channelId, wanted, verified);
      return verified;
    }

    const delegate: string[] = [];
    const ownerPresent = new Map<string, boolean>();
    const hasOwner = (sessionId: string): boolean => {
      const cached = ownerPresent.get(sessionId);
      if (cached !== undefined) return cached;
      const present = options.hasOwnerSession(sessionId);
      ownerPresent.set(sessionId, present);
      return present;
    };
    for (const turnId of wanted) {
      const count = scan.counts.get(turnId) ?? 0;
      if (count === 0) continue;
      const ownerSessionId = scan.owners.get(turnId);
      if (
        count > 1
        || scan.fallbackTurns.has(turnId)
        || ownerSessionId === undefined
        || !hasOwner(ownerSessionId)
        || options.isJournalTurnTombstoned(channelId, turnId)
        || (ownerSessionId !== channelId && options.isJournalTurnTombstoned(ownerSessionId, turnId))
      ) {
        delegate.push(turnId);
        continue;
      }
      verified.add(turnId);
    }
    if (delegate.length > 0) await verifyIndividually(channelId, delegate, verified);
    return verified;
  };
}
