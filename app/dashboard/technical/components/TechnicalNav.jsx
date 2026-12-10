"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

/**
 * In-module tab strip. Carries the current `?project=` through so the registry
 * and the sheet chooser stay pointed at the same project as you move between
 * them.
 */
// In the order the work flows: request in at the desk → assigned and worked →
// reported (survey, job card, calibration, inspection) → resources → signed off.
const ITEMS = [
  { step: 1, label: "Service desk", href: "/dashboard/technical/tickets" },
  { step: 2, label: "My work", href: "/dashboard/technical/my-work" },
  { step: 3, label: "New report", href: "/dashboard/technical/new" },
  { step: 4, label: "Calibration", href: "/dashboard/calibration" },
  { step: 5, label: "Inspection", href: "/dashboard/inspection" },
  { step: 6, label: "Resources", href: "/dashboard/technical/resources" },
  { step: 7, label: "Report registry", href: "/dashboard/technical", exact: true },
  { label: "Dashboard", href: "/dashboard/technical/overview" },
];

export default function TechnicalNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const project = searchParams.get("project");
  const suffix = project ? `?project=${project}` : "";

  return (
    <nav className="tech-nav">
      {ITEMS.map((item) => {
        const active = item.exact
          ? pathname === item.href
          : pathname === item.href || pathname.startsWith(item.href + "/");
        return (
          <Link key={item.href} href={`${item.href}${suffix}`} className={active ? "active" : ""}>
            {item.step ? (
              <span className="tech-nav-step" aria-label={`Step ${item.step}`}>
                {item.step}
              </span>
            ) : null}
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
