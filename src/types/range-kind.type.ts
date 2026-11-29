import type { RANGE_KINDS } from '../constants/range-kinds.constant';

/** The kind of a floating version specifier. */
export type RangeKind = (typeof RANGE_KINDS)[number];
