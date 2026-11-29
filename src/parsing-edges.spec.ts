import { createServer, type Server, type Socket } from 'node:net';

import { classifyStatementLock } from './classify-statement-lock';
import { connectWithRetry } from './connect-with-retry';
import { STEP_KIND } from './constants/step-kind.constant';
import { TIMER_LIMIT } from './constants/timer-limit.constant';
import { normalizeColumnType } from './normalize-column-type';
import { readDirectives } from './read-directives';

describe('parsing without a database: snapshot types, header, locks', () => {
  // On the left, how a drizzle-kit snapshot writes it (or a custom type); on the right, Postgres format_type.
  it.each([
    ['int[]', 'integer[]'],
    ['int4[][]', 'integer[][]'],
    ['int8[]', 'bigint[]'],
    ['int2[]', 'smallint[]'],
    ['bool[]', 'boolean[]'],
    ['float8[]', 'double precision[]'],
    ['float4[]', 'real[]'],
    ['timestamptz(3)', 'timestamp(3) with time zone'],
    ['timestamptz(3)[]', 'timestamp(3) with time zone[]'],
    ['timetz(6)', 'time(6) with time zone'],
    ['numeric(10, 2)', 'numeric(10,2)'],
    ['numeric(3, 1)[]', 'numeric(3,1)[]'],
    ['char', 'character(1)'],
    ['char[]', 'character(1)[]'],
    ['character', 'character(1)'],
  ])('snapshot type %s matches format_type %s', (snapshot, catalog) => {
    expect(normalizeColumnType(snapshot)).toBe(normalizeColumnType(catalog));
  });

  it.each([
    ['int', 'bigint'],
    ['numeric(10, 2)', 'numeric(10,3)'],
    ['char(2)', 'character(1)'],
    ['timestamptz(3)', 'timestamp(6) with time zone'],
    ['int[]', 'integer'],
  ])('twin: different types %s and %s are distinguished', (snapshot, catalog) => {
    expect(normalizeColumnType(snapshot)).not.toBe(normalizeColumnType(catalog));
  });

  it.each([
    ['-- pg-migrate:batched batch=100=abc', 'batch=100=abc'],
    ['-- pg-migrate:batched pause=', 'pause='],
    ['-- pg-migrate:batched batch=1e3', 'batch=1e3'],
    ['-- pg-migrate:batched batch=0x10', 'batch=0x10'],
    [`-- pg-migrate:batched pause=${TIMER_LIMIT.MAX_DELAY_MS + 1}`, `pause=${TIMER_LIMIT.MAX_DELAY_MS + 1}`],
  ])('header %s is refused naming the parameter', (header, param) => {
    expect(() => readDirectives('m', `${header}\nUPDATE t SET a = 1`)).toThrow(`parameter "${param}"`);
  });

  it('twin: boundary values of batch and pause are accepted', () => {
    expect(
      readDirectives('m', `-- pg-migrate:batched batch=1 pause=${TIMER_LIMIT.MAX_DELAY_MS}\nUPDATE t`),
    ).toMatchObject({ kind: STEP_KIND.batched, batchSize: 1, pauseMs: TIMER_LIMIT.MAX_DELAY_MS });
  });

  it.each([
    '-- pg-migrate:no-transaction\n-- pg-migrate:batched\nUPDATE t',
    '-- pg-migrate:batched\n-- pg-migrate:no-transaction\nUPDATE t',
  ])('no-transaction and batched together are refused: %s', (text) => {
    expect(() => readDirectives('m', text)).toThrow('mutually exclusive');
  });

  it('a BOM at the start of the file does not hide the first directive (trim removes U+FEFF)', () => {
    expect(
      readDirectives('m', '﻿-- pg-migrate:no-transaction\nCREATE INDEX CONCURRENTLY i ON t (a)'),
    ).toMatchObject({ kind: STEP_KIND.noTransaction });
  });

  it.each([
    [
      'ALTER TABLE t ADD COLUMN x int, VALIDATE CONSTRAINT c',
      { mode: 'ACCESS EXCLUSIVE', blocksWrites: true, blocksReads: true },
    ],
    [
      'ALTER TABLE t ALTER COLUMN a SET NOT NULL, ADD CONSTRAINT x CHECK (b IN (1, 2)) NOT VALID',
      { mode: 'ACCESS EXCLUSIVE', blocksWrites: true, blocksReads: true },
    ],
    [
      "ALTER TABLE t VALIDATE CONSTRAINT c, ALTER COLUMN a SET DEFAULT 'x,y'",
      { mode: 'ACCESS EXCLUSIVE', blocksWrites: true, blocksReads: true },
    ],
  ])('compound ALTER TABLE: the strongest lock of its actions: %s', (statement, lock) => {
    expect(classifyStatementLock(statement)).toMatchObject(lock);
  });

  it('compound ALTER TABLE: the notes of all actions; "held while all rows are checked" is not lost behind NOT VALID', () => {
    expect(
      classifyStatementLock(
        'ALTER TABLE t ALTER COLUMN a SET NOT NULL, ADD CONSTRAINT x CHECK (a > 0) NOT VALID',
      ).note,
    ).toContain('held while all rows are checked');
  });

  it('keywords inside a string are not an action: DEFAULT with the text "VALIDATE CONSTRAINT" is ADD COLUMN, ACCESS EXCLUSIVE', () => {
    expect(
      classifyStatementLock("ALTER TABLE t ADD COLUMN c text DEFAULT 'VALIDATE CONSTRAINT x'"),
    ).toMatchObject({
      mode: 'ACCESS EXCLUSIVE',
      blocksWrites: true,
    });
  });

  it('twin: a single action and commas inside parentheses and strings behave as before', () => {
    expect(classifyStatementLock('ALTER TABLE t VALIDATE CONSTRAINT c')).toMatchObject({
      mode: 'SHARE UPDATE EXCLUSIVE',
      blocksWrites: false,
    });
    expect(
      classifyStatementLock("ALTER TABLE t ADD CONSTRAINT c CHECK (a IN ('x,y', 'z')) NOT VALID"),
    ).toEqual(classifyStatementLock('ALTER TABLE t ADD CONSTRAINT c CHECK (a > 0) NOT VALID'));
  });
});

describe('connectWithRetry: cancellation and interval', () => {
  let server: Server;
  let port = 0;
  const sockets: Socket[] = [];
  beforeAll(async () => {
    // Accepts and stays silent: the connection attempt hangs until its ceiling.
    server = createServer((socket) => {
      sockets.push(socket);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    await new Promise((resolve) => server.close(resolve));
  });

  it('cancellation in the middle of an attempt interrupts it at once, not at the connection ceiling', async () => {
    const controller = new AbortController();
    const reason = new Error('deploy cancelled');
    setTimeout(() => controller.abort(reason), 200);
    const outcome = await Promise.race([
      connectWithRetry({ host: '127.0.0.1', port }, 20_000, 100, () => undefined, {
        signal: controller.signal,
      }).catch((error: unknown) => error),
      new Promise((resolve) => setTimeout(() => resolve('hanging'), 3_000)),
    ]);
    expect(outcome).toBe(reason);
  });

  it('an interval above the timer ceiling: one attempt and a refusal, not polling without a pause', async () => {
    const closing = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => closing.listen(0, '127.0.0.1', resolve));
    const closedPort = (closing.address() as { port: number }).port;
    const lines: string[] = [];
    try {
      const failure = await connectWithRetry(
        { host: '127.0.0.1', port: closedPort },
        1_500,
        TIMER_LIMIT.MAX_DELAY_MS + 5,
        (line) => lines.push(line),
      ).catch((error: unknown) => error as Error);
      expect((failure as Error).message).toMatch(/^Database unreachable within 1500 ms \(1 attempts\)/);
      expect(lines).toEqual([]);
    } finally {
      await new Promise((resolve) => closing.close(resolve));
    }
  });
});
