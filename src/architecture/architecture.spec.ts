import { resolve } from 'node:path';

import type { ArchConfig } from '@hoshinotatsuya/arch-gates';
import { rules } from '@hoshinotatsuya/arch-gates/rules';

/**
 * The gates that the family's packages check in consumers, applied to this package itself.
 * The "one file — one entity" allowances are a ratchet: `ARCH_UPDATE=1` only
 * lowers them to the actual count; a new offender is added by editing the file by hand.
 */
const ARCH: ArchConfig = { root: resolve(__dirname, '..', '..') };

rules.oneDeclarationPerFile(ARCH, {
  allowlist: 'src/architecture/one-declaration-per-file.allowlist.json',
  minSample: 15,
});

rules.specsDoNotTimeWithWallClock(ARCH, {
  allowlist: 'src/architecture/wall-clock-in-specs.allowlist.json',
  minSample: 3,
});

rules.noEmptyDirectories(ARCH, { minVisited: 3 });

// tsconfig.examples.json — README examples (examples/*.ts) and their execution against a database (src/examples.db.spec.ts).
rules.typeCheckNotSuppressed(ARCH, { tsconfigs: { 'tsconfig.json': 18, 'tsconfig.examples.json': 4 } });

rules.noForbiddenScripts(ARCH, { scripts: ['Cyrillic'], allowFiles: ['README.ru.md'], minFiles: 130 });
