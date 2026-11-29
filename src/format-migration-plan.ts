import type { MigrationPlan } from './types/migration-plan.type';

/** The plan as lines for the deploy log: step, migration, statement (up to 120 characters) and its lock. */
export function formatMigrationPlan(plan: MigrationPlan): string[] {
  const outOfOrder =
    plan.outOfOrder.length > 0
      ? [
          `out of order (older than the last applied one; runMigrations refuses them without allowOutOfOrder): ${plan.outOfOrder.join(', ')}`,
        ]
      : [];
  if (plan.steps.length === 0) {
    return [
      plan.deferred.length > 0
        ? `nothing to apply; deferred until phase contract: ${plan.deferred.join(', ')}`
        : 'nothing to apply',
      ...outOfOrder,
    ];
  }
  const lines: string[] = [];
  plan.steps.forEach((step, index) => {
    lines.push(
      `step ${index + 1} (${step.kind}): ${step.migrations.map((migration) => migration.tag).join(', ')}`,
    );
    for (const migration of step.migrations) {
      for (const statement of migration.statements) {
        const text = statement.text.replace(/\s+/g, ' ');
        const flags = [
          statement.lock.blocksWrites ? 'blocks writes' : '',
          statement.lock.blocksReads ? 'blocks reads' : '',
        ].filter((flag) => flag !== '');
        lines.push(
          `  ${migration.tag}: ${text.length > 120 ? `${text.slice(0, 117)}...` : text} — ` +
            `${statement.lock.mode ?? 'lock not classified'}` +
            `${flags.length > 0 ? ` (${flags.join(', ')})` : ''}: ${statement.lock.note}`,
        );
      }
    }
  });
  if (plan.deferred.length > 0) {
    lines.push(`deferred until phase contract: ${plan.deferred.join(', ')}`);
  }
  return [...lines, ...outOfOrder];
}
