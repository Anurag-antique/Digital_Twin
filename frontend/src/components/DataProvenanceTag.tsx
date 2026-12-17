import type { ProvenanceKind } from '../../../shared/types.ts';

export type { ProvenanceKind };

const LABELS: Record<ProvenanceKind, { text: string; tone: string }> = {
  reported: { text: 'Reported Data', tone: 'text-emerald-700' },
  predicted: { text: 'Predicted Forecast', tone: 'text-teal-700' },
  outdated: { text: 'Outdated (>72h)', tone: 'text-amber-700' },
  synthetic: { text: 'Synthetic Demo Data', tone: 'text-slate-600' },
  simulated: { text: 'Simulated Logistics', tone: 'text-amber-700' },
};

export function DataProvenanceTag({ kind, detail }: { kind: ProvenanceKind; detail?: string }) {
  const item = LABELS[kind];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${item.tone} whitespace-nowrap`}>
      <span>{item.text}</span>
      {detail ? (
        <>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span className="font-mono text-slate-500">{detail}</span>
        </>
      ) : null}
    </span>
  );
}
