// Stage Tracker: move a matter on when a pasted email mentions the next stage.
export const STAGES = ['instruction', 'searches', 'enquiries', 'report', 'exchange', 'completion'] as const;

const RULES: [number, (b: string) => boolean, string][] = [
  [1, b => b.includes('search'), 'Searches detected – stage advanced.'],
  [2, b => b.includes('enquir') || b.includes('reply'), 'Enquiries detected – stage advanced.'],
  [3, b => b.includes('report'), 'Report on Title detected – stage advanced.'],
  [4, b => b.includes('exchange'), 'Exchange detected – stage advanced.'],
  [5, b => b.includes('completion'), 'Completion detected – stage advanced.'],
];

export function classify(text: unknown, current: unknown): { stage: number; message: string } {
  const body = String(text ?? '').slice(0, 20000).toLowerCase();
  let stage = Number.isInteger(current) ? Math.min(Math.max(current as number, 0), STAGES.length - 1) : 0;
  for (const [to, hit, message] of RULES) {
    if (hit(body) && stage < to) { stage = to; return { stage, message }; }
  }
  return { stage, message: 'No matching stage keyword found.' };
}
