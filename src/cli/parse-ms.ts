import { CliUsageError } from '../cli-kit/cli-usage.error';
import { safeEcho } from './safe-echo';

/**
 * A numeric flag: plain decimal digits only (no `5s`, `1e3`, `-1`, `0x10`). The range is the library's own
 * check (`resolveMigrateSettings`), not a copy here.
 */
export function parseMs(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!/^[0-9]{1,16}$/.test(value)) {
    const echo = safeEcho(value);
    throw new CliUsageError(
      `--${flag} takes a whole number of milliseconds (digits only)${echo === undefined ? '' : `, got "${echo}"`}`,
    );
  }
  return Number(value);
}
