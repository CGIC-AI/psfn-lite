/**
 * The Garden's two transcript directives. The companion's reply can carry
 * `::garden-memory{id="<memory id>"}` for a memory card or
 * `::garden-layer-diff{layer="<prompt layer id>"}` for the last change to a
 * persona layer. Desktop renders the claimed name in place
 * (apps/desktop/src/lib/transcript-directives.ts). The attributes are model
 * output: each is checked before it becomes part of a path, and a bad one
 * renders as a short note.
 */
import { LAYER_ID, MEMORY_ID, path, type LayerDiff, type MemoryDetail, type Rest } from './api.ts';
import { lineDiff } from './diff.ts';
import { readThemeMode, useGardenStyles } from './theme.ts';
import { Badge, Card, Muted, Show, memoryTypeTone, useLoad, when } from './ui.tsx';

export const MEMORY_DIRECTIVE = 'garden-memory';
export const LAYER_DIFF_DIRECTIVE = 'garden-layer-diff';

const lineClass = {
  same: 'g-diff-line',
  added: 'g-diff-line g-diff-line--added',
  removed: 'g-diff-line g-diff-line--removed',
} as const;
const mark = { same: ' ', added: '+', removed: '−' } as const;

export function MemoryDirective({ rest, attrs }: { rest: Rest; attrs: Readonly<Record<string, string>> }) {
  useGardenStyles();
  const id = attrs['id'] ?? '';
  const valid = MEMORY_ID.test(id);
  const detail = useLoad<MemoryDetail>(rest, valid ? path.memory(id) : null);
  const mode = readThemeMode();
  if (!valid) return <Muted>(a memory card without a valid memory id)</Muted>;
  return (
    <div className="psfn-garden g-inline-card" data-garden-mode={mode}>
      <Show loaded={detail}>
        {({ memory }) => (
          <Card label={`memory ${memory.id}`} accent={memoryTypeTone(memory.type)}>
            <div className="g-prose">{memory.text}</div>
            <div style={{ marginTop: 8 }}>
              <Badge tone={memoryTypeTone(memory.type)}>{memory.type}</Badge>
              <Muted>{memory.sensitivity} · importance {memory.importance} · {when(memory.extractedAt)}</Muted>
            </div>
          </Card>
        )}
      </Show>
    </div>
  );
}

export function LayerDiffView({ rest, layerId }: { rest: Rest; layerId: string }) {
  useGardenStyles();
  const diff = useLoad<LayerDiff>(rest, path.layerDiff(layerId));
  // The route answers 404 with "Prompt layer not found or no previous version" for a layer never changed.
  if (diff.error !== null) return <Muted>No change to show: {diff.error}</Muted>;
  return (
    <Show loaded={diff}>
      {(d) => {
        const lines = lineDiff(d.oldContent, d.newContent);
        return (
          <pre aria-label={`layer ${layerId} change`} className="g-diff">
            {lines.map((line, index) => (
              <div key={index} data-diff={line.kind} className={lineClass[line.kind]}>{mark[line.kind]} {line.text}</div>
            ))}
          </pre>
        );
      }}
    </Show>
  );
}

export function LayerDiffDirective({ rest, attrs }: { rest: Rest; attrs: Readonly<Record<string, string>> }) {
  useGardenStyles();
  const layerId = attrs['layer'] ?? '';
  const mode = readThemeMode();
  if (!LAYER_ID.test(layerId)) return <Muted>(a layer change without a valid layer id)</Muted>;
  return (
    <div className="psfn-garden g-inline-card" data-garden-mode={mode}>
      <LayerDiffView rest={rest} layerId={layerId} />
    </div>
  );
}
