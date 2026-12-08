import { safeEcho } from './safe-echo';

describe('safeEcho', () => {
  it('repeats a short plain value, never one that could carry a connection string or a password', () => {
    expect(safeEcho('migrat')).toBe('migrat');
    expect(safeEcho('x'.repeat(100))).toBe(`${'x'.repeat(80)}…`);
    expect(['postgres://u:p@h/db', 'u:p@h', 'password=x', 'PASSWORD'].map(safeEcho)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
