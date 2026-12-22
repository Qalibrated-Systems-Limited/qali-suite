"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { T } from "@/components/erp-ui";

const TABS = [
  { href: "/dashboard/qalifleet", label: "Overview" },
  { href: "/dashboard/qalifleet/approvals", label: "Approvals" },
  { href: "/dashboard/qalifleet/records", label: "Records" },
  { href: "/dashboard/qalifleet/phones", label: "Phones & PINs", manage: true },
  { href: "/dashboard/qalifleet/setup", label: "Fleet setup", manage: true },
];

export default function QaliFleetNav({ canManage }) {
  const path = usePathname();
  return (
    <nav aria-label="QaliFleet" style={{ display: "flex", flexWrap: "wrap", gap: 0, margin: "16px 0 22px", borderBottom: "1px solid var(--border)" }}>
      {TABS.filter((t) => canManage || !t.manage).map((t) => {
        const active = t.href === "/dashboard/qalifleet" ? path === t.href : path?.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            style={{
              padding: "9px 18px",
              fontSize: 13,
              textDecoration: "none",
              fontWeight: active ? 700 : 400,
              color: active ? "var(--foreground)" : "var(--muted-foreground)",
              borderBottom: active ? `2px solid ${T.gold}` : "2px solid transparent",
              marginBottom: -1,
            }}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
