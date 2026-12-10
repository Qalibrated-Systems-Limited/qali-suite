"use client";

import { CORE_STANDARDS, standardShort } from "@/lib/quality-standards";

/**
 * Pick the standards a record belongs to. ISO 9001, ISO/IEC 17025 and
 * ISO/IEC 17020 are separate boxes at the top; other standards and the
 * company's own below.
 */
export default function StandardsPicker({ standards = [], value = [], onChange, label = "Standards" }) {
  const core = standards.filter((s) => CORE_STANDARDS.some((c) => c.code === s.code));
  const other = standards.filter((s) => !core.includes(s) && !s.custom);
  const own = standards.filter((s) => s.custom);
  const toggle = (code) => onChange(value.includes(code) ? value.filter((c) => c !== code) : [...value, code]);
  const Box = ({ s }) => (
    <label
      title={s.title}
      style={{
        display: "flex", alignItems: "flex-start", gap: 8, padding: "7px 9px", borderRadius: 8, cursor: "pointer",
        border: `1.5px solid ${value.includes(s.code) ? "var(--tech-gold, #c9a227)" : "var(--border)"}`,
        background: value.includes(s.code) ? "rgba(201,162,39,0.08)" : "var(--background)",
      }}
    >
      <input type="checkbox" checked={value.includes(s.code)} onChange={() => toggle(s.code)} style={{ marginTop: 2 }} />
      <span style={{ fontSize: 12.5, lineHeight: 1.3 }}>
        <strong>{s.code}</strong>
        {s.edition ? <span style={{ color: "var(--muted-foreground)" }}>:{s.edition}</span> : null}
        <span style={{ display: "block", color: "var(--muted-foreground)", fontSize: 11.5 }}>{s.title}</span>
      </span>
    </label>
  );
  const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 6 };
  return (
    <fieldset style={{ border: "none", padding: 0, margin: "0 0 14px" }}>
      <legend style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>{label}</legend>
      <div style={grid}>{core.map((s) => <Box key={s.code} s={s} />)}</div>
      {(other.length > 0 || own.length > 0) && (
        <details style={{ marginTop: 8 }} open={value.some((c) => !CORE_STANDARDS.some((x) => x.code === c))}>
          <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--muted-foreground)" }}>Other standards ({other.length + own.length})</summary>
          <div style={{ ...grid, marginTop: 6 }}>{[...other, ...own].map((s) => <Box key={s.code} s={s} />)}</div>
        </details>
      )}
    </fieldset>
  );
}

/** Small badges for a record's standards. */
export function StandardBadges({ value = [] }) {
  if (!value?.length) return <span style={{ color: "var(--muted-foreground)" }}>—</span>;
  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 4 }}>
      {value.map((c) => (
        <span key={c} title={c} style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 6px", borderRadius: 5, background: "var(--muted)", color: "var(--foreground)", whiteSpace: "nowrap" }}>
          {standardShort(c)}
        </span>
      ))}
    </span>
  );
}
