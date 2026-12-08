import type { REFUSAL_REASON } from '../constants/refusal-reason.constant';

export type RefusalReason = (typeof REFUSAL_REASON)[keyof typeof REFUSAL_REASON];
