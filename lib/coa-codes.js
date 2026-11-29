import "server-only";

// The code series live in lib/coa-series.js, which the account form can read
// too. COA_RANGES stays as the standard series for existing callers.
import { CODE_SERIES } from "./coa-series";

export {
  DIRECT_COST_SUBTYPES,
  nextCodeInRange,
  suggestCodes,
  rangeFor,
  rangeKeyFor,
  codeProblem,
  translateCode,
} from "./coa-series";

export const COA_RANGES = CODE_SERIES.standard.ranges;
