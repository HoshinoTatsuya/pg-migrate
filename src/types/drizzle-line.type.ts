import type { DRIZZLE_LINE } from '../constants/drizzle-line.constant';

export type DrizzleLine = (typeof DRIZZLE_LINE)[keyof typeof DRIZZLE_LINE];
