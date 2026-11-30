/**
 * The PERMANENT departmental roles every company has, on top of the core
 * roles in lib/utils.js `userRoles`. Each is authorised as its base role until
 * an administrator edits its permissions. They cannot be deleted or renamed;
 * their permissions can be changed, and reset to these defaults.
 *
 * Seeded for every company (see app/db/repositories/customRoles.ts
 * ensureStandardRoles), so a new company has them too.
 */
export const STANDARD_ROLES = Object.freeze([
  { name: "Managing Director", baseRole: "Manager", description: "Leads the company; final approval of claims, advances and major spend." },
  { name: "Technical Manager", baseRole: "Manager", description: "Leads the technical department: assigns jobs, approves reports and resources." },
  { name: "Quality Manager", baseRole: "Manager", description: "Owns the quality system: NCRs, CAPAs, audits and SOPs (ISO 9001 / 17025)." },
  { name: "Operations Manager", baseRole: "Manager", description: "Runs day-to-day operations, fleet and site work." },
  { name: "Technician", baseRole: "Employee", description: "Carries out calibration, inspection and service work." },
  { name: "Sales Representative", baseRole: "Employee", description: "Handles customers, leads and quotations." },
  { name: "HSE Officer", baseRole: "Employee", description: "Health, safety and environment: incidents, PPE, toolbox talks." },
  { name: "Inspector", baseRole: "Employee", description: "Carries out inspections (ISO/IEC 17020) and writes the reports." },
  { name: "Project Manager", baseRole: "Manager", description: "Runs projects: budgets, programme, site diary, certificates." },
  { name: "Business Development Manager", baseRole: "Sales Manager", description: "Leads bids, pre-sales and key accounts." },
  { name: "ICT Officer", baseRole: "Employee", description: "Looks after systems, devices and the service desk." },
  { name: "Driver", baseRole: "Employee", description: "Drives company vehicles; trips, fuel and vehicle checks." },
  { name: "Front Office", baseRole: "Employee", description: "Reception, visitors, calls and incoming documents." },
]);
