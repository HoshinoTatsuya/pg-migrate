import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { EXIT_CODE } from '../cli-kit/exit-code.constant';
import { pgMigrateHelp } from './pg-migrate-help';
import { PG_MIGRATE_OPTIONS } from './pg-migrate-options.constant';

/**
 * The CLI part of the READMEs is checked against the code: the help blocks are the `--help` output, the exit-code
 * table has exactly the codes of `EXIT_CODE`, the CI examples are quotes of `examples/ci/*.yml`, and every flag
 * those examples pass exists for the command they pass it to.
 */
const ROOT = join(__dirname, '..', '..');
const CI = readdirSync(join(ROOT, 'examples', 'ci'))
  .filter((name) => name.endsWith('.yml'))
  .map((name) => `examples/ci/${name}`)
  .sort();

describe.each(['README.md', 'README.ru.md'])('the CLI in %s', (readme) => {
  const text = readFileSync(join(ROOT, readme), 'utf8');

  it('every help block is the --help output of its command (at least the main one and migrate)', () => {
    const blocks = [
      ...text.matchAll(/<!-- cli-help: pg-migrate (?:(\w+) )?--help -->\n```text\n([\s\S]*?)```/g),
    ];
    expect(blocks.map((block) => block[1] ?? 'main')).toEqual(expect.arrayContaining(['main', 'migrate']));
    for (const [, command, body] of blocks) {
      expect({ command, body }).toEqual({ command, body: pgMigrateHelp(command) });
    }
  });

  it('the exit-code table lists exactly the codes of EXIT_CODE', () => {
    const table = text.split('<!-- exit-codes -->\n')[1]?.split('\n\n')[0] ?? '';
    const codes = [...table.matchAll(/^\| (\d+) \|/gm)].map((match) => Number(match[1]));
    expect(codes.length).toBeGreaterThan(5);
    expect([...codes].sort((a, b) => a - b)).toEqual(Object.values(EXIT_CODE).sort((a, b) => a - b));
  });

  it('the CI examples are quotes of examples/ci, every file quoted', () => {
    const blocks = [
      ...text.matchAll(/<!-- example: (examples\/ci\/[\w.-]+\.yml) -->\n```yaml\n([\s\S]*?)```/g),
    ];
    expect(CI.length).toBeGreaterThanOrEqual(2);
    expect([...new Set(blocks.map((block) => block[1]))].sort()).toEqual(CI);
    for (const [, file, body] of blocks) {
      expect({ file, body }).toEqual({ file, body: readFileSync(join(ROOT, file as string), 'utf8') });
    }
  });
});

describe('the flags of the CI examples', () => {
  it('exist for the command they are passed to', () => {
    const calls = CI.flatMap((file) =>
      [
        ...readFileSync(join(ROOT, file), 'utf8')
          .replace(/\n\s+--/g, ' --')
          .matchAll(/pg-migrate (\w+)([^\n]*)/g),
      ].map((match) => ({
        command: match[1] as string,
        flags: [...(match[2] ?? '').matchAll(/--([\w-]+)/g)].map((flag) => flag[1]),
      })),
    );
    expect(calls.length).toBeGreaterThanOrEqual(4);
    const unknown = calls.flatMap(({ command, flags }) => {
      const allowed: readonly string[] = [
        ...PG_MIGRATE_OPTIONS.common,
        ...(PG_MIGRATE_OPTIONS.byCommand[command as keyof typeof PG_MIGRATE_OPTIONS.byCommand] ?? []),
      ];
      return flags.filter((flag) => !allowed.includes(flag as string)).map((flag) => `${command} --${flag}`);
    });
    expect(unknown).toEqual([]);
  });
});
