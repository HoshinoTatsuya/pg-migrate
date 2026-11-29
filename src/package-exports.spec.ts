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

describe('package exports map', () => {
  it('the entries are exactly the root, the declared subpaths and package.json', () => {
    expect(Object.keys(manifest.exports).sort()).toEqual(
      ['.', './package.json', ...SUBPATHS.map((name) => `./${name}`)].sort(),
    );
  });

  it('every entry leads to an existing source module; the root matches main/types', () => {
    const targets = Object.entries(manifest.exports).filter(([key]) => key !== './package.json');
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

  it('typesVersions mirrors the subpaths', () => {
    const mirrored = manifest.typesVersions?.['*'] ?? {};
    expect(Object.keys(mirrored).sort()).toEqual([...SUBPATHS].sort());
    for (const name of SUBPATHS) {
      const target = manifest.exports[`./${name}`];
      expect(mirrored[name]).toEqual([typeof target === 'string' ? target : target?.types]);
    }
  });
});
