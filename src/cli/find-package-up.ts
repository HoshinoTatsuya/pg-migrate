import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Where `require(name)` from `from` would land, by Node's own walk up the `node_modules` folders, and the
 * version found there. The package's `package.json` is read from the disk: drizzle-orm 1.x does not export it.
 */
export function findPackageUp(from: string, name: string): { version: string; path: string } | undefined {
  let dir = resolve(from);
  for (;;) {
    const manifest = join(dir, 'node_modules', name, 'package.json');
    if (existsSync(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown };
        if (typeof parsed.version === 'string') {
          return { version: parsed.version, path: realpathSync(dirname(manifest)) };
        }
      } catch {
        // An unreadable manifest is not an installation: keep walking, as Node would fail there.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}
