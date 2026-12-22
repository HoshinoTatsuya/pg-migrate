import { NO_LOCK_MODE } from './constants/no-lock-mode.constant';
import type { MigrationPlan } from './types/migration-plan.type';
import { withoutLeadingComments } from './without-leading-comments';

/**
 * The plan as lines for the deploy log: step, migration, statement (up to 120 characters) and its lock.
 * The header (`-- pg-migrate:…` lines) and other comments before a statement are not printed: the header is a
 * property of the file, already shown as the step kind. A statement that blocks nothing on existing tables is
 * "no blocking lock", one the rules do not know is "lock not classified".
 */
export function formatMigrationPlan(plan: MigrationPlan): string[] {
  const outOfOrder =
    plan.outOfOrder.length > 0
      ? [
          `out of order (older than the last applied one; runMigrations refuses them without allowOutOfOrder): ${plan.outOfOrder.join(', ')}`,
        ]
      : [];
  const edited =
    plan.edited.length > 0
      ? [
          `edited after being applied (not repeated; the database matches the previous text — or the folder is another application's): ${plan.edited.join(', ')}`,
        ]
      : [];
  if (plan.steps.length === 0) {
    return [
      plan.deferred.length > 0
        ? `nothing to apply; deferred until phase contract: ${plan.deferred.join(', ')}`
        : 'nothing to apply',
      ...outOfOrder,
      ...edited,
    ];
  }
  const lines: string[] = [];
  plan.steps.forEach((step, index) => {
    lines.push(
      `step ${index + 1} (${step.kind}): ${step.migrations.map((migration) => migration.tag).join(', ')}`,
    );
    for (const migration of step.migrations) {
      if (migration.appliedStatements !== undefined) {
        lines.push(
          `  ${migration.tag}: partially applied, continues after statement ${migration.appliedStatements}`,
        );
      }
      for (const statement of migration.statements) {
        const text = withoutLeadingComments(statement.text).replace(/\s+/g, ' ');
        const flags = [
          statement.lock.blocksWrites ? 'blocks writes' : '',
          statement.lock.blocksReads ? 'blocks reads' : '',
        ].filter((flag) => flag !== '');
        lines.push(
          `  ${migration.tag}: ${text.length > 120 ? `${text.slice(0, 117)}...` : text} — ` +
            `${statement.lock.mode === NO_LOCK_MODE ? 'no blocking lock' : (statement.lock.mode ?? 'lock not classified')}` +
            `${flags.length > 0 ? ` (${flags.join(', ')})` : ''}: ${statement.lock.note}`,
        );
      }
    }
  });
  if (plan.deferred.length > 0) {
    lines.push(`deferred until phase contract: ${plan.deferred.join(', ')}`);
  }
  return [...lines, ...outOfOrder, ...edited];
}
