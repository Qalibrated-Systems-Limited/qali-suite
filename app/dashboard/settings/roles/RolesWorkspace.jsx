"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Lock,
  Shield,
  ShieldCheck,
  UserCog,
  Plus,
  Save,
  RotateCcw,
  Copy,
  Pencil,
  Trash2,
  Power,
  Search,
  Loader2,
  Users,
  X,
} from "lucide-react";
import {
  setRolePermissionsAction,
  resetRolePermissionsAction,
  createCustomRoleAction,
  updateCustomRoleAction,
  deleteCustomRoleAction,
  setCustomRoleActiveAction,
} from "@/app/db/actions/role-actions";

/**
 * Roles & Permissions, as one workspace.
 *
 * Left: every role, in three groups — SuperAdmin (locked), Permanent roles
 * (always there; permissions editable, never deleted or renamed) and Custom
 * roles (the company's own). Right: the chosen role's details and its
 * permissions, module by module, in a ledger-style table.
 */

const CORE_DESCRIPTIONS = {
  Admin: "Full administration of this company.",
  CFO: "Finance leadership: approvals, close, reporting.",
  "Finance Manager": "Runs finance: payments, approvals, tax.",
  Accountant: "Day-to-day bookkeeping and invoicing.",
  "Sales Manager": "Sales team, quotations, pricing and customers.",
  "Procurement Officer": "Purchasing, suppliers and bills.",
  Manager: "Department head: approvals across operations.",
  "Store Manager": "Runs the store: receipts, issues, counts.",
  Storekeeper: "Store work: receiving, issuing, counting.",
  "HR Manager": "People, leave, payroll and HR records.",
  Employee: "Self-service: requests, leave, expenses, tasks.",
  Viewer: "Read-only access.",
};

function Field({ label, children }) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

const input =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40";

function RoleDialog({ title, initial, baseChoices, onClose, onSubmit, busy, lockName }) {
  const [name, setName] = useState(initial.name ?? "");
  const [description, setDescription] = useState(initial.description ?? "");
  const [startFrom, setStartFrom] = useState(initial.startFrom ?? baseChoices[0]?.value ?? "Employee");
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between border-b border-border bg-muted/40 px-4 py-3">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-muted-foreground hover:bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3 p-4">
          <Field label="Role name">
            <input value={name} onChange={(e) => setName(e.target.value)} disabled={lockName} className={input} placeholder="e.g. Site Supervisor" />
          </Field>
          <Field label="Description">
            <input value={description} onChange={(e) => setDescription(e.target.value)} className={input} placeholder="What people in this role do" />
          </Field>
          {initial.showStartFrom && (
            <Field label="Start with the permissions of">
              <select value={startFrom} onChange={(e) => setStartFrom(e.target.value)} className={input}>
                {baseChoices.map((b) => (
                  <option key={b.value} value={b.value}>
                    {b.label}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-border bg-muted/20 px-4 py-3">
          <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted">
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || name.trim().length < 2}
            onClick={() => onSubmit({ name: name.trim(), description: description.trim(), startFrom })}
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-60"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
          </button>
        </div>
      </div>
    </div>
  );
}

export default function RolesWorkspace({ modules, roles, canManage }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [selected, setSelected] = useState(roles.find((r) => r.name === "Admin")?.name ?? roles[0]?.name);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState(null); // {mode:'new'|'edit'|'copy'}
  const [draft, setDraft] = useState(() => Object.fromEntries(roles.map((r) => [r.name, new Set(r.keys)])));

  const total = useMemo(() => modules.reduce((a, m) => a + m.permissions.length, 0), [modules]);
  const superAdmin = roles.find((r) => r.name === "SuperAdmin");
  const permanent = roles.filter((r) => r.name !== "SuperAdmin" && (!r.isCustom || r.isSystem));
  const custom = roles.filter((r) => r.isCustom && !r.isSystem);
  const role = roles.find((r) => r.name === selected) ?? permanent[0];
  const locked = role?.name === "SuperAdmin";
  const editable = canManage && !locked;
  // A role created since the page loaded has no draft yet: start from what it holds.
  const current = draft[role?.name] ?? new Set(role?.keys ?? []);
  const original = useMemo(() => new Set(role?.keys ?? []), [role]);
  const dirty = current.size !== original.size || [...current].some((k) => !original.has(k));

  const kind = locked ? "Locked" : role?.isCustom && !role?.isSystem ? "Custom" : "Permanent";
  const describe = (r) => r.description || CORE_DESCRIPTIONS[r.name] || (r.isCustom ? `Acts as ${r.baseRole} until edited.` : "");

  const q = query.trim().toLowerCase();
  const shownModules = modules
    .map((m) => ({
      ...m,
      permissions: m.permissions.filter(
        (p) => !q || p.label.toLowerCase().includes(q) || (p.description || "").toLowerCase().includes(q) || m.module.toLowerCase().includes(q),
      ),
    }))
    .filter((m) => m.permissions.length);

  const setKeys = (updater) =>
    setDraft((d) => ({ ...d, [role.name]: updater(new Set(d[role.name] ?? role.keys ?? [])) }));
  const toggle = (key) =>
    editable &&
    setKeys((s) => {
      s.has(key) ? s.delete(key) : s.add(key);
      return s;
    });
  const toggleModule = (m, on) =>
    editable &&
    setKeys((s) => {
      for (const p of m.permissions) on ? s.add(p.key) : s.delete(p.key);
      return s;
    });

  const run = (fn, ok) =>
    start(async () => {
      try {
        const r = await fn();
        if (r?.error) return toast.error(r.error);
        toast.success(r?.message || ok);
        router.refresh();
      } catch {
        toast.error("That did not go through — refresh the page and try again.");
      }
    });

  const baseChoices = roles
    .filter((r) => r.name !== "SuperAdmin")
    .map((r) => ({ value: r.name, label: r.name }));

  const createRole = async ({ name, description, startFrom }) => {
    const from = roles.find((r) => r.name === startFrom);
    const fd = new FormData();
    fd.append("name", name);
    fd.append("description", description);
    fd.append("baseRole", from?.isCustom ? from.baseRole : startFrom);
    const r = await createCustomRoleAction(null, fd);
    if (r?.error) return r;
    // Start from exactly what that role holds now, not only its base defaults.
    const keys = [...(draft[startFrom] ?? new Set(from?.keys ?? []))];
    await setRolePermissionsAction(name, keys);
    setSelected(name);
    setDialog(null);
    return { success: true, message: `Role "${name}" created with ${keys.length} permissions.` };
  };

  const editRole = async ({ name, description }) => {
    const fd = new FormData();
    fd.append("id", role.id);
    fd.append("name", name);
    fd.append("description", description);
    fd.append("baseRole", role.baseRole);
    const r = await updateCustomRoleAction(null, fd);
    if (!r?.error) {
      setSelected(name);
      setDialog(null);
    }
    return r;
  };

  const RoleItem = ({ r }) => {
    const active = r.name === role?.name;
    return (
      <li>
        <button
          type="button"
          onClick={() => setSelected(r.name)}
          aria-current={active ? "true" : undefined}
          className={`flex w-full items-center gap-2 border-l-2 px-3 py-2 text-left text-sm transition-colors ${
            active ? "border-primary bg-primary/10 font-semibold text-foreground" : "border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          } ${r.isActive === false ? "opacity-60" : ""}`}
        >
          <span className="min-w-0 flex-1 truncate">{r.name}</span>
          {r.holders > 0 && (
            <span className="flex shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground" title={`${r.holders} people`}>
              <Users className="h-3 w-3" /> {r.holders}
            </span>
          )}
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">{r.keys.length}</span>
        </button>
      </li>
    );
  };

  const GroupTitle = ({ icon: Icon, children, action }) => (
    <div className="flex items-center justify-between border-y border-border bg-muted/50 px-3 py-1.5">
      <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        <Icon className="h-3.5 w-3.5" /> {children}
      </span>
      {action}
    </div>
  );

  if (!role) return null;

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm lg:grid lg:grid-cols-[17rem_1fr]">
      {/* ── Role list ─────────────────────────────────────────── */}
      <aside className="border-b border-border lg:border-b-0 lg:border-r">
        <div className="max-h-[22rem] overflow-y-auto lg:max-h-[calc(100vh-12rem)]">
          {superAdmin && (
            <>
              <GroupTitle icon={Lock}>Platform</GroupTitle>
              <ul>
                <RoleItem r={superAdmin} />
              </ul>
            </>
          )}
          <GroupTitle icon={ShieldCheck}>Permanent roles · {permanent.length}</GroupTitle>
          <ul>
            {permanent.map((r) => (
              <RoleItem key={r.name} r={r} />
            ))}
          </ul>
          <GroupTitle
            icon={UserCog}
            action={
              canManage && (
                <button
                  type="button"
                  onClick={() => setDialog({ mode: "new" })}
                  className="flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/10"
                >
                  <Plus className="h-3 w-3" /> New
                </button>
              )
            }
          >
            Custom roles · {custom.length}
          </GroupTitle>
          <ul>
            {custom.length === 0 ? (
              <li className="px-3 py-3 text-xs text-muted-foreground">None yet. Create one for a job your company has that the permanent roles do not cover.</li>
            ) : (
              custom.map((r) => <RoleItem key={r.name} r={r} />)
            )}
          </ul>
        </div>
      </aside>

      {/* ── Role detail ───────────────────────────────────────── */}
      <section className="min-w-0">
        <header className="border-b border-border px-4 py-4 sm:px-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold tracking-tight">{role.name}</h2>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    kind === "Locked"
                      ? "bg-zinc-500/15 text-zinc-700 dark:text-zinc-300"
                      : kind === "Permanent"
                        ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                        : "bg-violet-500/15 text-violet-700 dark:text-violet-300"
                  }`}
                >
                  {kind}
                </span>
                {role.isActive === false && (
                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">Inactive</span>
                )}
                {!locked && (
                  <span className="text-[11px] text-muted-foreground">{role.explicit ? "· customised" : "· standard permissions"}</span>
                )}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{describe(role)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {current.size} of {total} permissions · {role.holders || 0} {role.holders === 1 ? "person holds" : "people hold"} this role
                {role.isCustom ? ` · authorised as ${role.baseRole} where a permission is not listed` : ""}
              </p>
            </div>
            {canManage && !locked && (
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={busy || !dirty}
                  onClick={() => run(() => setRolePermissionsAction(role.name, [...current]), "Saved")}
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save
                </button>
                {dirty && (
                  <button
                    type="button"
                    onClick={() => setDraft((d) => ({ ...d, [role.name]: new Set(role.keys) }))}
                    className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted"
                  >
                    Discard
                  </button>
                )}
                {role.explicit && !dirty && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => confirm(`Put ${role.name} back to its standard permissions?`) && run(() => resetRolePermissionsAction(role.name), "Reset")}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Reset
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDialog({ mode: "copy" })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted"
                  title="Make a new custom role starting from this one"
                >
                  <Copy className="h-3.5 w-3.5" /> Duplicate
                </button>
                {role.isCustom && (
                  <button
                    type="button"
                    onClick={() => setDialog({ mode: "edit" })}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted"
                  >
                    <Pencil className="h-3.5 w-3.5" /> {role.isSystem ? "Description" : "Rename"}
                  </button>
                )}
                {role.isCustom && !role.isSystem && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(() => setCustomRoleActiveAction(role.id, role.isActive === false), role.isActive === false ? "Activated" : "Deactivated")}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted"
                    >
                      <Power className="h-3.5 w-3.5" /> {role.isActive === false ? "Activate" : "Deactivate"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        confirm(`Delete the role "${role.name}"?`) &&
                        run(async () => {
                          const r = await deleteCustomRoleAction(role.id);
                          if (!r?.error) setSelected("Admin");
                          return r;
                        }, "Deleted")
                      }
                      className="inline-flex items-center gap-1.5 rounded-md border border-destructive/40 px-3 py-1.5 text-sm text-destructive hover:bg-destructive/5"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          {locked && (
            <p className="mt-3 flex items-center gap-1.5 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
              <Lock className="h-3.5 w-3.5" /> SuperAdmin is the platform owner and always holds every permission. It cannot be changed.
            </p>
          )}
          <div className="relative mt-3">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a permission…"
              aria-label="Find a permission"
              className={`${input} pl-8`}
            />
          </div>
        </header>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <tbody>
              {shownModules.map((m) => {
                const held = m.permissions.filter((p) => locked || current.has(p.key)).length;
                const all = held === m.permissions.length;
                return [
                  <tr key={`h-${m.module}`} className="border-y border-border bg-muted/50">
                    <th colSpan={2} className="px-4 py-2 text-left sm:px-5">
                      <span className="text-xs font-semibold uppercase tracking-wider">{m.module}</span>
                      <span className="ml-2 text-[11px] font-normal text-muted-foreground">
                        {held}/{m.permissions.length}
                      </span>
                    </th>
                    <th className="w-24 px-4 py-2 text-right sm:px-5">
                      {editable && (
                        <button type="button" onClick={() => toggleModule(m, !all)} className="text-[11px] font-semibold text-primary hover:underline">
                          {all ? "Clear all" : "Select all"}
                        </button>
                      )}
                    </th>
                  </tr>,
                  ...m.permissions.map((p) => {
                    const on = locked || current.has(p.key);
                    const changed = !locked && on !== original.has(p.key);
                    return (
                      <tr
                        key={p.key}
                        onClick={() => toggle(p.key)}
                        className={`border-b border-border/60 ${editable ? "cursor-pointer hover:bg-muted/30" : ""} ${changed ? "bg-amber-500/5" : ""}`}
                      >
                        <td className="w-10 py-2 pl-4 sm:pl-5">
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={!editable}
                            onChange={() => toggle(p.key)}
                            onClick={(e) => e.stopPropagation()}
                            aria-label={p.label}
                            className="h-4 w-4 accent-primary"
                          />
                        </td>
                        <td className="py-2 pr-2">
                          <span className="font-medium">{p.label}</span>
                          {p.description && <span className="block text-xs text-muted-foreground">{p.description}</span>}
                        </td>
                        <td className="px-4 py-2 text-right text-[11px] text-amber-700 dark:text-amber-400 sm:px-5">{changed ? "unsaved" : ""}</td>
                      </tr>
                    );
                  }),
                ];
              })}
            </tbody>
          </table>
          {shownModules.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No permission matches “{query}”.</p>}
        </div>
      </section>

      {dialog?.mode === "new" && (
        <RoleDialog
          title="New custom role"
          initial={{ showStartFrom: true, startFrom: "Employee" }}
          baseChoices={baseChoices}
          busy={busy}
          onClose={() => setDialog(null)}
          onSubmit={(v) => run(() => createRole(v), "Created")}
        />
      )}
      {dialog?.mode === "copy" && (
        <RoleDialog
          title={`Duplicate ${role.name}`}
          initial={{ name: `${role.name} (copy)`, description: describe(role), showStartFrom: true, startFrom: role.name }}
          baseChoices={baseChoices}
          busy={busy}
          onClose={() => setDialog(null)}
          onSubmit={(v) => run(() => createRole(v), "Created")}
        />
      )}
      {dialog?.mode === "edit" && (
        <RoleDialog
          title={role.isSystem ? `${role.name} — description` : `Rename ${role.name}`}
          initial={{ name: role.name, description: role.description }}
          lockName={role.isSystem}
          baseChoices={baseChoices}
          busy={busy}
          onClose={() => setDialog(null)}
          onSubmit={(v) => run(() => editRole(v), "Saved")}
        />
      )}
    </div>
  );
}
