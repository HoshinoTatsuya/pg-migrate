import type { StepReport } from '../types/step-report.type';

/** A step of the JSON report: whole milliseconds, batch counts only for a batched step. */
export function stepJson(step: StepReport): Record<string, unknown> {
  return {
    tags: [...step.tags],
    kind: step.kind,
    durationMs: Math.round(step.durationMs),
    ...(step.rows === undefined ? {} : { rows: step.rows }),
    ...(step.batches === undefined ? {} : { batches: step.batches }),
  };
}
