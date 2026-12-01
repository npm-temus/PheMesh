/**
 * The −log10(p) axis-break constants, in one place.
 *
 * Three modules independently declared the same two numbers: the Manhattan
 * model, the region view model, and the PheWAS axis (`yAxisForMaximum`). They
 * are one scientific convention, not three, and a release that moved the break
 * in one plot while leaving the others would be a silent inconsistency between
 * charts a reader compares side by side.
 *
 * The two are NOT interchangeable and must not be collapsed into one:
 * `AXIS_BREAK_TRIGGER_Q` decides WHETHER to compress, `AXIS_BREAK_Q` decides
 * WHERE the compressed segment starts. An axis only breaks once the data
 * demands it, and then it breaks well below the maximum.
 */

/** Where the compressed upper segment begins, once compression is active. */
export const AXIS_BREAK_Q = 20;

/** The maximum −log10(p) above which the axis compresses at all. */
export const AXIS_BREAK_TRIGGER_Q = 40;
