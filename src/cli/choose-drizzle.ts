import { CliUsageError } from '../cli-kit/cli-usage.error';
import type { DrizzleChoice } from './drizzle-choice.type';
import { findPackageUp } from './find-package-up';

/**
 * The migrator is drizzle's, so which drizzle-orm runs decides how the journal is read (0.45: newer than the
 * last `created_at`; 1.x: by name, upgrading the table). pg-migrate loads drizzle-orm from its own location;
 * the project's copy is looked up from `projectDir`. Same version (or the project has none): run. Different
 * versions, or none at all: a usage error naming both, before the library is loaded.
 */
export function chooseDrizzle(projectDir: string, ownDir: string, toolVersion: string): DrizzleChoice {
  const project = findPackageUp(projectDir, 'drizzle-orm');
  const own = findPackageUp(ownDir, 'drizzle-orm');
  if (own === undefined) {
    throw new CliUsageError(
      project === undefined
        ? 'drizzle-orm is not installed: install the drizzle-orm line of your drizzle-kit next to pg-migrate ' +
            '(npm i -D drizzle-orm @hoshinotatsuya/pg-migrate) and run npx --no-install pg-migrate'
        : `the project has drizzle-orm ${project.version} (${project.path}), but pg-migrate cannot load drizzle-orm ` +
            `from its own installation (${ownDir}): install pg-migrate in the project ` +
            '(npm i -D @hoshinotatsuya/pg-migrate) and run npx --no-install pg-migrate',
    );
  }
  if (project !== undefined && project.version !== own.version) {
    throw new CliUsageError(
      `the project uses drizzle-orm ${project.version} (${project.path}), pg-migrate would run drizzle-orm ` +
        `${own.version} (${own.path}). Install pg-migrate in the project (npm i -D @hoshinotatsuya/pg-migrate) and ` +
        `run npx --no-install pg-migrate, or pin the same version: npx -p drizzle-orm@${project.version} ` +
        `-p @hoshinotatsuya/pg-migrate@${toolVersion} pg-migrate …`,
    );
  }
  if (findPackageUp(ownDir, 'pg') === undefined) {
    throw new CliUsageError('pg is not installed where pg-migrate can load it: npm i -D pg');
  }
  return {
    version: own.version,
    line: own.version.startsWith('0.') ? '0.45' : '1',
    from: project === undefined ? 'pg-migrate' : 'project',
    path: own.path,
  };
}
