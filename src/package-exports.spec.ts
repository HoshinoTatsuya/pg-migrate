import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The exports map is the API boundary: a dist file outside it is unavailable to the consumer.
 * Every entry leads to an existing source module, typesVersions mirrors
 * the subpaths for moduleResolution node10 (it does not read exports), and the root entry
 * matches main/types for those who read only them.
 */
const ROOT = join(__dirname, '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  main: string;
  types: string;
  exports: Record<string, string | { types: string; default: string }>;
  typesVersions?: Record<string, Record<string, string[]>>;
};
const SUBPATHS: readonly string[] = [];
/** Non-code entries: the JSON Schema of the CLI report (a file of the package, not a module). */
const FILES: Readonly<Record<string, string>> = {
  './schema/report.v1.json': './schema/pg-migrate-report.v1.schema.json',
};

describe('package exports map', () => {
  it('the entries are exactly the root, the declared subpaths and package.json', () => {
    expect(Object.keys(manifest.exports).sort()).toEqual(
      ['.', './package.json', ...Object.keys(FILES), ...SUBPATHS.map((name) => `./${name}`)].sort(),
    );
  });

  it('every entry leads to an existing source module; the root matches main/types', () => {
    const targets = Object.entries(manifest.exports).filter(
      ([key]) => key !== './package.json' && FILES[key] === undefined,
    );
    for (const [, target] of targets) {
      if (typeof target === 'string') {
        throw new Error(`entry without types/default conditions: ${target}`);
      }
      expect(target.types.replace(/\.d\.ts$/, '')).toBe(target.default.replace(/\.js$/, ''));
      expect(
        existsSync(join(ROOT, target.default.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts'))),
      ).toBe(true);
    }
    expect(manifest.exports['.']).toEqual({ types: manifest.types, default: manifest.main });
    expect(targets.length).toBe(1 + SUBPATHS.length);
  });

  it('the file entries lead to shipped files that exist', () => {
    const files = (manifest as unknown as { files: string[] }).files;
    for (const [entry, target] of Object.entries(FILES)) {
      expect(manifest.exports[entry]).toBe(target);
      expect(existsSync(join(ROOT, target))).toBe(true);
      expect(files).toContain(target.split('/')[1]);
    }
  });

  it('the bin is the built CLI of src/cli/pg-migrate.ts', () => {
    const { bin } = manifest as unknown as { bin: Record<string, string> };
    expect(bin).toEqual({ 'pg-migrate': './dist/cli/pg-migrate.js' });
    expect(existsSync(join(ROOT, 'src', 'cli', 'pg-migrate.ts'))).toBe(true);
    expect(
      readFileSync(join(ROOT, 'src', 'cli', 'pg-migrate.ts'), 'utf8').startsWith('#!/usr/bin/env node\n'),
    ).toBe(true);
  });

  it('typesVersions mirrors the subpaths', () => {
    const mirrored = manifest.typesVersions?.['*'] ?? {};
    expect(Object.keys(mirrored).sort()).toEqual([...SUBPATHS].sort());
    for (const name of SUBPATHS) {
      const target = manifest.exports[`./${name}`];
      expect(mirrored[name]).toEqual([typeof target === 'string' ? target : target?.types]);
    }
  });
});
