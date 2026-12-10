// ============================================
// THE STANDARDS QUALITY RECORDS ARE KEPT AGAINST
// SOPs, nonconformances (NCs) and audits name the standards they belong to.
// ISO 9001, ISO/IEC 17025 and ISO/IEC 17020 are separate choices — a lab
// procedure and an inspection procedure are audited separately — and a
// record can name more than one. A company adds its own (a client's code, a
// sector scheme) on the Quality page.
// Plain JS: the forms read the same list the server checks.
// ============================================

export const CORE_STANDARDS = [
  { code: "ISO 9001", title: "Quality management systems", edition: "2015" },
  { code: "ISO/IEC 17025", title: "Testing and calibration laboratories", edition: "2017" },
  { code: "ISO/IEC 17020", title: "Inspection bodies", edition: "2012" },
];

export const OTHER_STANDARDS = [
  { code: "ISO 45001", title: "Occupational health and safety", edition: "2018" },
  { code: "ISO 14001", title: "Environmental management", edition: "2015" },
  { code: "ISO/IEC 27001", title: "Information security", edition: "2022" },
  { code: "ISO 10012", title: "Measurement management systems", edition: "2003" },
  { code: "ISO 50001", title: "Energy management", edition: "2018" },
  { code: "ISO 22000", title: "Food safety management", edition: "2018" },
  { code: "ISO/IEC 17065", title: "Product certification bodies", edition: "2012" },
  { code: "ISO 19011", title: "Guidelines for auditing management systems", edition: "2018" },
  { code: "OIML R 76", title: "Non-automatic weighing instruments" },
  { code: "OIML R 60", title: "Load cells" },
  { code: "OIML R 111", title: "Weights (test masses)" },
  { code: "Weights and Measures Act (Cap. 513)", title: "Kenyan legal metrology" },
  { code: "KENAS requirements", title: "Kenya Accreditation Service policies" },
];

export const BUILT_IN_STANDARDS = [...CORE_STANDARDS, ...OTHER_STANDARDS];
export const BUILT_IN_CODES = BUILT_IN_STANDARDS.map((s) => s.code);

/** Every standard a company can choose: built-in, then its own. */
export function standardsFor(custom = []) {
  const own = (custom || [])
    .map((c) => String(c).trim())
    .filter((c) => c && !BUILT_IN_CODES.includes(c))
    .map((code) => ({ code, title: "Added by the company", custom: true }));
  return [...BUILT_IN_STANDARDS, ...own];
}

/** The chosen codes that exist, each once, in list order. */
export function cleanStandards(chosen, custom = []) {
  const allowed = standardsFor(custom).map((s) => s.code);
  const want = new Set((Array.isArray(chosen) ? chosen : []).map((c) => String(c).trim()));
  return allowed.filter((c) => want.has(c));
}

/** Short badge text: "17025" for ISO/IEC 17025, the code otherwise. */
export function standardShort(code) {
  const m = /^ISO(?:\/IEC)? (\d{4,5})$/.exec(code);
  return m ? m[1] : code;
}
