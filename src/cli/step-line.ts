import type { StepReport } from '../types/step-report.type';

/** A step in the text summary: `  0004_backfill (batched, 120000 rows in 24 batches, 3900 ms)`. */
export function stepLine(step: StepReport): string {
  const batches = step.rows === undefined ? '' : `${step.rows} rows in ${step.batches ?? 0} batches, `;
  return `  ${step.tags.join(', ')} (${step.kind}, ${batches}${Math.round(step.durationMs)} ms)`;
}
