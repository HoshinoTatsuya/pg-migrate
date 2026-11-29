import { Client } from 'pg';

import { connectWithRetry } from './connect-with-retry';
import { migrationFailure } from './migration-failure';
import { withLostConnection } from './with-lost-connection';

const STRANGE = [
  ['without a prototype', (): unknown => Object.create(null)],
  [
    'with a throwing toString',
    (): unknown => ({
      toString: () => {
        throw new Error('toString');
      },
    }),
  ],
] as const;

/**
 * A failure whose `String()` throws: the reason text is built without a TypeError;
 * otherwise the branch that handles the migrator failure would hide the original reason.
 */
describe('the migrator failure text does not throw', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(STRANGE)('migrationFailure: a failure %s gives an Error with a text', (_label, make) => {
    const failure = migrationFailure(make());
    expect(failure.message).toBe('Migrations not applied: [object Object]');
  });

  it.each(STRANGE)(
    'withLostConnection: a failure %s is extended with the disconnect reason',
    (_label, make) => {
      const result = withLostConnection(make(), new Error('terminating connection')) as Error;
      expect(result.message).toBe(
        '[object Object]\nmigrator connection closed by the server: terminating connection',
      );
    },
  );

  it.each(STRANGE)(
    'connectWithRetry: the connection failed %s, a deadline refusal with the reason text',
    async (_label, make) => {
      jest.spyOn(Client.prototype, 'connect').mockImplementation(() => Promise.reject(make()));
      jest.spyOn(Client.prototype, 'end').mockImplementation(() => Promise.resolve());
      const lines: string[] = [];
      await expect(
        connectWithRetry({ host: '127.0.0.1', port: 1 }, 1, 1, (line) => lines.push(line)),
      ).rejects.toThrow(/last reason: \[object Object\]$/);
    },
  );
});
