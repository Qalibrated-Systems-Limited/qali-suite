-- ============================================================================
-- EVERY COMPANY HAS THE PERMANENT DEPARTMENTAL ROLES
--
-- Beside the core roles, every company now has Technical Manager, Quality
-- Manager, Operations Manager, Technician, Sales Representative and HSE
-- Officer as permanent roles: assignable, permissions editable, never deleted
-- or renamed (lib/standard-roles.js). The roles page also tops this up for a
-- company created later.
--
-- SAFE TO APPLY because: inserts only what a company does not already have,
-- and marks same-named roles a company made itself as permanent.
-- ============================================================================

INSERT INTO "custom_roles" (company_id, name, base_role, description, is_system, created_by_name)
SELECT c.id, v.name, v.base, v.descr, true, 'System'
  FROM companies c
  CROSS JOIN (VALUES
    ('Technical Manager', 'Manager', 'Leads the technical department: assigns jobs, approves reports and resources.'),
    ('Quality Manager', 'Manager', 'Owns the quality system: NCRs, CAPAs, audits and SOPs (ISO 9001 / 17025).'),
    ('Operations Manager', 'Manager', 'Runs day-to-day operations, fleet and site work.'),
    ('Technician', 'Employee', 'Carries out calibration, inspection and service work.'),
    ('Sales Representative', 'Employee', 'Handles customers, leads and quotations.'),
    ('HSE Officer', 'Employee', 'Health, safety and environment: incidents, PPE, toolbox talks.')
  ) AS v(name, base, descr)
 WHERE NOT EXISTS (
   SELECT 1 FROM custom_roles r WHERE r.company_id = c.id AND lower(r.name) = lower(v.name)
 );--> statement-breakpoint

UPDATE "custom_roles" SET is_system = true
 WHERE lower(name) IN ('technical manager', 'quality manager', 'operations manager', 'technician', 'sales representative', 'hse officer')
   AND NOT is_system;
