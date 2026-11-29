// ============================================
// CHART-OF-ACCOUNTS CODE SERIES
// ============================================
// Which thousand-block each kind of account lives in. A company picks one
// series (Settings → Chart of accounts); new codes are suggested and checked
// against it, and "Renumber" moves an existing chart from one series to the
// other keeping each code's last three digits (1130 → 4130).
//
// Plain JS with no server-only import: the account form reads the ranges too.

export const CODE_SERIES = {
  standard: {
    label: "Standard",
    summary: "1000 Assets · 2000 Liabilities · 3000 Equity · 4000 Revenue · 5000 Cost of sales · 6000 Expenses",
    ranges: {
      asset: [1000, 1999],
      liability: [2000, 2999],
      equity: [3000, 3999],
      revenue: [4000, 4999],
      direct_cost: [5000, 5999],
      expense: [6000, 6999],
    },
  },
  cost_code: {
    label: "Cost code",
    summary:
      "1000 Revenue · 2000 Cost · 3000 Expenses · 4000 Inventory · 5000 Assets · 6000 Liabilities · 7000 Equity",
    ranges: {
      revenue: [1000, 1999],
      direct_cost: [2000, 2999],
      expense: [3000, 3999],
      inventory: [4000, 4999],
      asset: [5000, 5999],
      liability: [6000, 6999],
      equity: [7000, 7999],
    },
  },
};

export const SERIES_NAMES = Object.keys(CODE_SERIES);

export const RANGE_LABELS = {
  asset: "Assets",
  inventory: "Inventory",
  liability: "Liabilities",
  equity: "Equity",
  revenue: "Revenue",
  direct_cost: "Cost of sales",
  expense: "Expenses",
};

// Expense subtypes that book to the cost-of-sales block.
export const DIRECT_COST_SUBTYPES = new Set(["cogs", "direct_cost", "adjustment", "inventory_adjustment"]);
// Asset subtypes that book to the inventory block, where the series has one.
export const INVENTORY_SUBTYPES = new Set(["inventory"]);

export function seriesOf(name) {
  return CODE_SERIES[name] ?? CODE_SERIES.standard;
}

/** The block an account belongs in: a key of the series' ranges. */
export function rangeKeyFor(seriesName, accountType, subType) {
  const { ranges } = seriesOf(seriesName);
  if (accountType === "expense" && DIRECT_COST_SUBTYPES.has(subType)) return "direct_cost";
  if (accountType === "asset" && INVENTORY_SUBTYPES.has(subType) && ranges.inventory) return "inventory";
  return accountType;
}

export function rangeFor(seriesName, accountType, subType) {
  return seriesOf(seriesName).ranges[rangeKeyFor(seriesName, accountType, subType)] ?? null;
}

/** Why a code does not fit the series, or null when it does. */
export function codeProblem(seriesName, code, accountType, subType) {
  const c = String(code ?? "").trim();
  if (!/^\d{4}/.test(c)) return "Account codes start with four digits, e.g. 3120.";
  const range = rangeFor(seriesName, accountType, subType);
  if (!range) return null;
  const n = parseInt(c.slice(0, 4), 10);
  if (n < range[0] || n > range[1]) {
    const key = rangeKeyFor(seriesName, accountType, subType);
    return `${RANGE_LABELS[key] ?? accountType} codes run from ${range[0]} to ${range[1]} in the ${seriesOf(seriesName).label.toLowerCase()} series.`;
  }
  return null;
}

/**
 * A code moved from one series to another, keeping its place in the block.
 * Null when the code is not in any block of the source series, or the target
 * block is too small for it.
 */
export function translateCode(code, accountType, subType, fromName, toName) {
  const c = String(code ?? "");
  const m = /^(\d{4})(.*)$/.exec(c);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  const from = seriesOf(fromName).ranges;
  // The block the code is IN, not the one its type says — a chart can hold
  // a code someone typed in the wrong block, and that keeps its block.
  const fromKey = Object.keys(from).find((k) => n >= from[k][0] && n <= from[k][1]);
  if (!fromKey) return null;
  let toKey = fromKey;
  if (fromKey === "asset" || fromKey === "inventory") {
    toKey = rangeKeyFor(toName, "asset", accountType === "asset" ? subType : null);
  }
  const to = seriesOf(toName).ranges[toKey];
  if (!to) return null;
  const moved = to[0] + (n - from[fromKey][0]);
  if (moved > to[1]) return null;
  return String(moved) + m[2];
}

/**
 * Next suggested code within [lo, hi], given existing code strings.
 * Steps +10 from the highest in range; falls back to first free slot
 * when the range tops out.
 */
export function nextCodeInRange(codes, [lo, hi]) {
  const nums = codes
    .map((c) => parseInt(c, 10))
    .filter((n) => Number.isFinite(n) && n >= lo && n <= hi)
    .sort((a, b) => a - b);

  if (nums.length === 0) return String(lo + 100);

  const taken = new Set(nums);
  const candidate = nums[nums.length - 1] + 10;
  if (candidate <= hi) return String(candidate);

  for (let n = lo + 1; n <= hi; n++) {
    if (!taken.has(n)) return String(n);
  }
  return "";
}

/** Suggestions for every block of a series from one list of codes. */
export function suggestCodes(codes, seriesName = "standard") {
  const out = {};
  for (const [key, range] of Object.entries(seriesOf(seriesName).ranges)) {
    out[key] = nextCodeInRange(codes, range);
  }
  return out;
}
