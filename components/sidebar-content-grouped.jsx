"use client";

import {
  SlidersHorizontal,
  Workflow,
  Activity,
  Archive,
  ArrowLeftRight,
  Award,
  KeyRound,
  BarChart3,
  BookOpen,
  Boxes,
  Briefcase,
  Building2,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Clock,
  CreditCard,
  DollarSign,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  ClipboardList,
  Wifi,
  ReceiptText,
  HandCoins,
  CalendarCheck,
  FolderKanban,
  FolderTree,
  Gavel,
  HardHat,
  LayoutDashboard,
  LifeBuoy,
  Link2,
  List,
  ListChecks,
  LogOut,
  Package,
  Plug,
  Receipt,
  ScanLine,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Store,
  Target,
  TrendingUp,
  Truck,
  User,
  Users,
  Wallet,
  Ruler,
  Scale,
  Plus,
  History,
  DatabaseBackup,
  Smartphone,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { clsx } from "clsx";
import { Avatar, AvatarFallback, AvatarImage } from "./ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "./ui/dropdown-menu";
import { getInitials } from "@/lib/utils";
import { logout } from "@/app/db/actions/auth-actions";
import { NextThemeToggler } from "./NextThemeToggler";
import { useState, useEffect } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./ui/tooltip";
import { QaliSuiteIcon, QaliSuiteMark } from "./qalisuite-logo";
import { SidebarClockWidget } from "./sidebar-clock-widget";
import { useCommandPalette } from "./command-palette-provider";

// ============================================
// PLAN GATING HELPER
// ============================================
import { getAllowedModules } from "@/lib/plans";
import * as navRules from "@/lib/permissions";
import { holdsNavKey } from "@/lib/permission-keys";
import { hrNavFor } from "@/lib/nav/hr-nav";
import { reportModulesFor } from "@/lib/reports/catalog";
// `can` rather than another canSeeXNav helper: GR/IR is read by procurement
// AND finance, which is a capability and not a menu group.
import { can } from "@/lib/capabilities";
import { HELPDESK_WRITE_ROLES } from "@/lib/utils/role-gates";
import { canManageQaliFleet, canSeeQaliFleet } from "@/lib/mobile/fleet";

// ============================================
// DEPARTMENTS
// ============================================
// The ERP is divided into departments — the same modules, presented and
// reached by the part of the business that owns them. This is organisation
// and navigation only: nothing here grants or removes access, which is still
// decided entirely by role + plan on each entry below (`hidden` / `hasMod`).
//
// `DEPARTMENTS` is the display order and the heading each one shows (and links
// to — /dashboard/departments/<slug>). `DEPARTMENT_OF` maps a top-level nav
// entry's `id` to the department it sits under; an entry with no mapping (the
// Dashboard, Approvals, Executive and KPIs singles) is company-wide and stays
// pinned above the departments. One source of truth: the sidebar headers and
// each department's landing dashboard both read these.
// Department config lives in a plain (non-client) module so a Server Component
// can import the real DEPARTMENTS array. Imported here for the render below and
// re-exported so existing imports from this module keep working.
import { DEPARTMENTS, departmentOf } from "./departments-config";
export { DEPARTMENTS, departmentOf };

// ============================================
// NAV GROUP CONFIGURATION - ERP FOCUSED
// ============================================
export const getNavigationGroups = (user) => {
  /**
   * The menu obeys the company's saved Roles & Permissions. Each "See …" rule
   * is the catalog permission of the same name: when the role was edited, the
   * saved set answers; otherwise the rule in lib/permissions.js does, as before.
   * `can(user, …)` below does the same for every capability.
   */
  const navRule = (label, rule) => (role) => {
    const saved = holdsNavKey(user, label);
    return saved !== null ? saved : rule(role);
  };
  const canSeeInventoryNav = navRule("See Inventory", navRules.canSeeInventoryNav);
  const canSeeSalesNav = navRule("See Sales", navRules.canSeeSalesNav);
  const canSeePurchasesNav = navRule("See Purchases", navRules.canSeePurchasesNav);
  const canSeeFinanceNav = navRule("See Finance", navRules.canSeeFinanceNav);
  const canSeeTaxNav = navRule("See Tax", navRules.canSeeTaxNav);
  const canSeeReportsNav = navRule("See Reports", navRules.canSeeReportsNav);
  const canSeeProjectsNav = navRule("See Projects", navRules.canSeeProjectsNav);
  const canSeeHRNav = navRule("See HR", navRules.canSeeHRNav);
  const canSeeSettingsNav = navRule("See Settings", navRules.canSeeSettingsNav);
  const canReviewClaims = navRule("Review claims", navRules.canReviewClaims);
  const canSeeApprovalsNav = navRule("See Approvals", navRules.canSeeApprovalsNav);

  const plan = user?.companyPlan || "free";
  const allowed = new Set(getAllowedModules(plan));
  const hasMod = (id) => user?.role === "SuperAdmin" || allowed.has(id);

  return [
  // Dashboard (ungrouped)
  {
    type: "single",
    icon: LayoutDashboard,
    label: "Dashboard",
    id: "dashboard",
    href: "/dashboard",
  },

  // ============================================
  // SHARED SERVICES (every role, every department)
  // ============================================
  // The things anyone does regardless of which department they sit in —
  // raise a requisition, claim an expense, book leave, log a ticket, see
  // their tasks and approvals. Ungated so they are reachable by everyone;
  // the pages themselves still scope what each person sees. Kept out of the
  // departments on purpose: a shared service belongs to no single one.
  {
    type: "group",
    label: "Shared Services",
    icon: ClipboardCheck,
    id: "shared",
    defaultOpen: true,
    items: [
      { icon: ListChecks, label: "My Tasks", id: "shared-tasks", href: "/dashboard/tasks" },
      { icon: FileText, label: "Requisitions", id: "shared-requisitions", href: "/dashboard/requests" },
      // Money for and from work, for everyone: ask for an advance before it is
      // spent, record what was spent to be paid back, and follow both.
      { icon: HandCoins, label: "Request an advance", id: "shared-advance", href: "/dashboard/claims/create/advance" },
      { icon: ReceiptText, label: "Record an expense", id: "shared-expense", href: "/dashboard/claims/create/reimbursement" },
      { icon: Receipt, label: "My expenses & advances", id: "shared-expenses", href: "/dashboard/my-claims" },
      { icon: Calendar, label: "My Leave", id: "shared-leave", href: "/dashboard/hr/my-leave" },
      { icon: LifeBuoy, label: "Help Desk", id: "shared-helpdesk", href: "/dashboard/helpdesk" },
      {
        icon: CheckSquare,
        label: "Approvals",
        id: "shared-approvals",
        href: "/dashboard/approvals",
        hidden: !canSeeApprovalsNav(user?.role),
      },
    ],
  },

  // Executive overview (ungrouped — the business at a glance)
  {
    type: "single",
    icon: TrendingUp,
    label: "Executive",
    id: "executive",
    href: "/dashboard/executive",
    // CEO reaches this via "Dashboard" (which redirects here) — showing both
    // was redundant. Only SuperAdmin needs the explicit entry.
    hidden: user?.role !== "SuperAdmin",
  },

  // KPIs (ungrouped — executive scorecard, same audience as Reports)
  {
    type: "single",
    icon: Target,
    label: "KPIs",
    id: "kpis",
    href: "/dashboard/kpis",
    hidden: !canSeeReportsNav(user?.role),
  },

  // ============================================
  // INVENTORY & PRODUCTS
  // ============================================
  {
    type: "group",
    label: "Inventory",
    icon: Package,
    id: "inventory",
    // Stock lives under Finance (departmentOf), but keeps its own identity as a
    // nested, collapsible sub-group rather than being flattened into Finance's
    // flat module list. `nested` tells the department renderer to preserve it.
    nested: true,
    order: 50,
    defaultOpen: false,
    hidden: !canSeeInventoryNav(user?.role),
    items: [
      {
        icon: Boxes,
        label: "Products",
        id: "products",
        href: "/dashboard/stocks",
        hidden: !canSeeInventoryNav(user?.role),
      },
      {
        icon: FolderTree,
        label: "Categories",
        id: "categories",
        href: "/dashboard/categories",
        hidden: !canSeeInventoryNav(user?.role),
      },
      {
        icon: Activity,
        label: "Stock Movements",
        id: "movements",
        href: "/dashboard/movements",
        hidden: !canSeeInventoryNav(user?.role),
      },
      {
        icon: ClipboardCheck,
        label: "Goods Receipt Notes",
        id: "grn",
        href: "/dashboard/grn",
        hidden: !canSeeInventoryNav(user?.role),
      },
      {
        icon: ShieldAlert,
        label: "Nonconformance (NCR)",
        id: "ncr",
        href: "/dashboard/ncr",
        hidden: !canSeeInventoryNav(user?.role),
      },
      {
        icon: FileText,
        label: "Stock Adjustments",
        id: "adjustments",
        href: "/dashboard/adjustments",
        hidden: !canSeeInventoryNav(user?.role),
      },
      {
        icon: ScanLine,
        label: "Stock Counts",
        id: "stock-counts",
        href: "/dashboard/stock-counts",
        hidden: !canSeeInventoryNav(user?.role),
      },
      {
        icon: Package,
        label: "Item Checkouts",
        id: "checkout",
        href: "/dashboard/checkout",
      },
      {
        icon: List,
        label: "Stock Requests",
        id: "requests",
        href: "/dashboard/requests",
      },
    ],
  },

  // ============================================
  // SALES
  // ============================================
  {
    type: "group",
    label: "CRM",
    icon: Target,
    id: "crm",
    defaultOpen: false,
    hidden: !canSeeSalesNav(user?.role),
    items: [
      {
        icon: Users,
        label: "Leads",
        id: "leads",
        href: "/dashboard/leads",
        hidden: !canSeeSalesNav(user?.role),
      },
      {
        icon: Briefcase,
        label: "Pipeline",
        id: "opportunities",
        href: "/dashboard/opportunities",
        hidden: !canSeeSalesNav(user?.role),
      },
    ],
  },
  {
    type: "group",
    label: "Sales",
    icon: ShoppingBag,
    id: "sales",
    defaultOpen: false,
    hidden: !canSeeSalesNav(user?.role),
    items: [
      {
        icon: Users,
        label: "Customers",
        step: 1,
        id: "customers",
        href: "/dashboard/customers",
        hidden: !canSeeSalesNav(user?.role),
      },
      {
        icon: FileText,
        label: "Quotes",
        step: 2,
        id: "quotes",
        href: "/dashboard/quotes",
        hidden: !canSeeSalesNav(user?.role),
      },
      {
        icon: ClipboardCheck,
        label: "Sales Orders",
        step: 3,
        id: "sales-orders",
        href: "/dashboard/sales-orders",
        hidden: !canSeeSalesNav(user?.role),
      },
      {
        icon: Receipt,
        label: "Invoices",
        step: 4,
        id: "invoices",
        href: "/dashboard/invoices",
        hidden: !canSeeSalesNav(user?.role),
      },
      {
        icon: CreditCard,
        label: "Payments Received",
        step: 5,
        id: "payments-received",
        href: "/dashboard/payments/received",
        hidden: !canSeeFinanceNav(user?.role),
      },
      {
        icon: Receipt,
        label: "Credit Notes",
        step: 6,
        id: "credit-notes",
        href: "/dashboard/credit-notes",
        hidden: !canSeeSalesNav(user?.role),
      },
      {
        icon: FileText,
        label: "Statements",
        step: 7,
        id: "statements",
        href: "/dashboard/statements",
        hidden: !canSeeFinanceNav(user?.role),
      },
    ],
  },

  // ============================================
  // PURCHASES
  // ============================================
  {
    type: "group",
    // A sub-module of Finance (departments-config): suppliers, orders,
    // receipts, bills and payments are one money process.
    label: "Procurement",
    icon: ShoppingCart,
    id: "purchases",
    nested: true,
    order: 40,
    defaultOpen: false,
    hidden: !canSeePurchasesNav(user?.role) || !hasMod("purchases"),
    items: [
      {
        icon: Users,
        label: "Suppliers",
        step: 1,
        id: "suppliers",
        href: "/dashboard/suppliers",
        hidden: !canSeePurchasesNav(user?.role),
      },
      {
        icon: FileText,
        label: "Purchase Orders",
        step: 2,
        id: "purchase-orders",
        href: "/dashboard/purchase-orders",
        hidden: !canSeePurchasesNav(user?.role),
      },
      {
        icon: ClipboardCheck,
        label: "Goods Receipts",
        step: 3,
        id: "purchases-grn",
        href: "/dashboard/grn",
        hidden: !canSeeInventoryNav(user?.role) && !canSeePurchasesNav(user?.role),
      },
      {
        icon: Receipt,
        label: "Bills",
        step: 4,
        id: "bills",
        href: "/dashboard/bills",
        hidden: !canSeeFinanceNav(user?.role) && user?.role !== "Procurement Officer",
      },
      {
        icon: Wallet,
        label: "Payments Made",
        step: 5,
        id: "payments-made",
        href: "/dashboard/payments/made",
        hidden: !canSeeFinanceNav(user?.role),
      },
      {
        icon: FileText,
        label: "Supplier Statements",
        step: 6,
        id: "supplier-statements",
        href: "/dashboard/supplier-statements",
        hidden: !canSeeFinanceNav(user?.role),
      },
      {
        /*
          ONE SCREEN, TWO MENUS. GR/IR is a single question asked by two
          departments: procurement needs to know which deliveries have not been
          invoiced, finance needs to know what the clearing account is holding.
          The same route appears under Accounting as well — a reconciliation
          where the two sides read different reports is how the arguments
          start.
        */
        icon: Scale,
        label: "GR/IR Reconciliation",
        step: 7,
        id: "gr-ir",
        href: "/dashboard/gr-ir",
        hidden: !can(user, "grir.view"),
      },
    ],
  },

  // ============================================
  // EXPENSES
  // ============================================
  {
    type: "group",
    label: "Expenses",
    icon: Wallet,
    id: "expenses",
    nested: true,
    order: 30,
    defaultOpen: false,
    items: [
      // "My expenses & advances" lives under Shared Services with the rest of
      // what every member of staff does for themselves.
      {
        icon: Wallet,
        label: "Employee Expenses",
        id: "all-claims",
        href: "/dashboard/claims",
        hidden: !canReviewClaims(user?.role) || !hasMod("all-claims"),
      },
      {
        icon: Receipt,
        label: "Operating Expenses",
        id: "expenses",
        href: "/dashboard/expenses",
        hidden: !canReviewClaims(user?.role) || !hasMod("all-claims"),
      },
    ],
  },

  // ============================================
  // PROJECTS
  // ============================================
  // A dropdown group, like Inventory/Finance/HR below — matches the
  // module's own sub-nav (app/dashboard/projects/components/ProjectsNav.jsx)
  // so the same eight sections are one click away from either place.
  // Ten became seven — a nav entry must own records, and five of the ten did
  // not. See PROJECTS-QALITRACK-PLAN.md §10.3. Timesheets made it eight: it
  // owns `project_timesheets`, and it was reachable only by opening a project
  // and scrolling, which is why nobody could find it.
  {
    type: "group",
    label: "Projects",
    icon: FolderKanban,
    id: "projects",
    defaultOpen: false,
    hidden: !canSeeProjectsNav(user?.role) || !hasMod("projects"),
    // Overview first: the department "Dashboard" link that used to lead here
    // went with the IA cleanup, which left the module's own home with no
    // entry at all. Starting a project sits right under it.
    items: [
      {
        icon: LayoutDashboard,
        label: "Overview",
        id: "projects-overview",
        href: "/dashboard/projects",
      },
      {
        icon: Plus,
        label: "New project",
        id: "projects-new",
        href: "/dashboard/projects/create",
      },
      {
        icon: Ruler,
        label: "Bill of Quantities",
        id: "projects-boq",
        href: "/dashboard/projects/boq",
      },
      {
        icon: Calendar,
        label: "Programme",
        id: "projects-programme",
        href: "/dashboard/projects/programme",
      },
      {
        icon: FileText,
        label: "Engineer's Instructions",
        id: "projects-instructions",
        href: "/dashboard/projects/instructions",
      },
      {
        icon: BookOpen,
        label: "Site Diary",
        id: "projects-diary",
        href: "/dashboard/projects/diary",
      },
      {
        icon: Clock,
        label: "Timesheets",
        id: "projects-timesheets",
        href: "/dashboard/projects/timesheets",
      },
      {
        icon: Receipt,
        label: "IPC & Payments",
        id: "projects-ipc",
        href: "/dashboard/projects/ipc",
      },
      {
        icon: Wallet,
        label: "Cash Requisitions",
        id: "projects-cash-requisitions",
        href: "/dashboard/projects/cash-requisitions",
      },
      // The portfolio registers — the screens that are about every project at
      // once (the template's Projects and Reporting groups). They are also
      // header buttons on the list page; here so they are one click away from
      // anywhere, the same as the sections above.
      {
        icon: ShieldCheck,
        label: "Sealed Budgets",
        id: "projects-sealed-budgets",
        href: "/dashboard/projects/sealed-budgets",
      },
      {
        icon: Archive,
        label: "Completed Work",
        id: "projects-archive",
        href: "/dashboard/projects/archive",
      },
      {
        icon: ShieldAlert,
        label: "Findings",
        id: "projects-findings",
        href: "/dashboard/projects/findings",
      },
    ],
  },

  // ============================================
  // FINANCE & ACCOUNTING
  // ============================================
  {
    type: "group",
    label: "Finance",
    icon: DollarSign,
    id: "finance",
    defaultOpen: false,
    hidden: !canSeeFinanceNav(user?.role) || !hasMod("finance"),
    items: [
      // Start here: every money process in order, with what is waiting.
      {
        icon: Workflow,
        label: "Processes",
        id: "finance-processes",
        order: 0,
        href: "/dashboard/finance/processes",
      },
      // The ledger and its setup, together — so Finance opens on a few
      // headings rather than a screen of links.
      {
        type: "group",
        id: "finance-accounting",
        label: "Accounting",
        icon: BookOpen,
        order: 10,
        items: [
          {
            icon: BookOpen,
            label: "Chart of Accounts",
            id: "accounts",
            href: "/dashboard/accounts",
            hidden: !canSeeFinanceNav(user?.role),
          },
          {
            icon: FileSpreadsheet,
            label: "Journal Entries",
            id: "journal",
            href: "/dashboard/journal",
            hidden: !canSeeFinanceNav(user?.role),
          },
          {
            icon: Calendar,
            label: "Fiscal Periods",
            id: "fiscal-periods",
            href: "/dashboard/settings/fiscal-periods",
            hidden: !canSeeFinanceNav(user?.role),
          },
          {
            icon: Briefcase, // or Building2 or Users
            label: "Parties",
            id: "parties",
            href: "/dashboard/parties",
            hidden: !canSeeFinanceNav(user?.role),
          },
          {
            icon: Package,
            label: "Fixed Assets",
            id: "assets",
            href: "/dashboard/assets",
            hidden: !canSeeFinanceNav(user?.role) || !hasMod("assets"),
          },
          {
            icon: Award,
            label: "Commissions",
            id: "commissions",
            href: "/dashboard/commissions",
            hidden: !canSeeFinanceNav(user?.role),
          },
        ],
      },
      {
        type: "group",
        id: "finance-banking",
        label: "Banking & Cash",
        icon: ArrowLeftRight,
        order: 20,
        items: [
          {
            icon: ArrowLeftRight,
            label: "Bank Feed",
            id: "bank-feed",
            href: "/dashboard/banking",
            hidden: !canSeeFinanceNav(user?.role),
          },
          {
            icon: Wallet,
            label: "Petty Cash",
            id: "petty-cash",
            href: "/dashboard/petty-cash",
            hidden: !canSeeFinanceNav(user?.role),
          },
        ],
      },
      {
        icon: Settings,
        label: "Finance Settings",
        id: "finance-settings",
        order: 99,
        href: "/dashboard/accounts/settings",
        hidden: !can(user, "finance.write"),
      },
    ],
  },

  // ============================================
  // TAX MANAGEMENT
  // ============================================
  {
    type: "group",
    label: "Taxes",
    icon: FileText,
    id: "tax",
    nested: true,
    order: 60,
    defaultOpen: false,
    hidden: !canSeeTaxNav(user?.role) || !hasMod("tax"),
    items: [
      {
        icon: FileSpreadsheet,
        label: "Tax Transactions",
        step: 1,
        id: "tax-transactions",
        href: "/dashboard/tax/transactions",
        hidden: !canSeeTaxNav(user?.role),
      },
      {
        icon: Receipt,
        label: "VAT Returns",
        step: 2,
        id: "vat-returns",
        href: "/dashboard/tax/vat",
        hidden: !canSeeTaxNav(user?.role),
      },
      {
        icon: FileText,
        label: "WHT Reports",
        step: 3,
        id: "wht-reports",
        href: "/dashboard/tax/wht",
        hidden: !canSeeTaxNav(user?.role),
      },
      {
        icon: Building2,
        label: "KRA Filings",
        step: 4,
        id: "kra-filings",
        href: "/dashboard/tax/kra",
        hidden: !canSeeTaxNav(user?.role),
      },
    ],
  },

  // ============================================
  // REPORTS & ANALYTICS
  // ============================================
  {
    type: "group",
    label: "Reports",
    icon: BarChart3,
    id: "reports",
    nested: true,
    order: 70,
    defaultOpen: false,
    hidden: !canSeeReportsNav(user?.role) && reportModulesFor(user?.role).length === 0,
    items: [
      // The report builder: every module's activity, the user's own way.
      {
        icon: SlidersHorizontal,
        label: "Report builder",
        id: "report-builder",
        href: "/dashboard/reports/custom",
        hidden: reportModulesFor(user?.role).length === 0,
      },
      // Financial Reports — finance roles only (P&L, Balance Sheet, etc.)
      {
        icon: TrendingUp,
        label: "Profit & Loss",
        id: "profit-loss",
        href: "/dashboard/reports/profit-loss",
        hidden: !canSeeFinanceNav(user?.role) || !hasMod("profit-loss"),
      },
      {
        icon: Building2,
        label: "Balance Sheet",
        id: "balance-sheet",
        href: "/dashboard/reports/balance-sheet",
        hidden: !canSeeFinanceNav(user?.role) || !hasMod("balance-sheet"),
      },
      {
        icon: Activity,
        label: "Cash Flow",
        id: "cash-flow",
        href: "/dashboard/reports/cash-flow",
        hidden: !canSeeFinanceNav(user?.role) || !hasMod("cash-flow"),
      },
      {
        icon: FileSpreadsheet,
        label: "Trial Balance",
        id: "trial-balance",
        href: "/dashboard/reports/trial-balance",
        hidden: !canSeeFinanceNav(user?.role) || !hasMod("trial-balance"),
      },
      {
        icon: BookOpen,
        label: "General Ledger",
        id: "general-ledger",
        href: "/dashboard/reports/general-ledger",
        hidden: !canSeeFinanceNav(user?.role) || !hasMod("general-ledger"),
      },
      {
        icon: Users,
        label: "AR Aging",
        id: "ar-aging",
        href: "/dashboard/reports/ar-aging",
        hidden: !canSeeFinanceNav(user?.role) || !hasMod("ar-aging"),
      },
      {
        icon: Building2,
        label: "AP Aging",
        id: "ap-aging",
        href: "/dashboard/reports/ap-aging",
        hidden: !canSeeFinanceNav(user?.role) || !hasMod("ap-aging"),
      },
      {
        // The same route as under Purchases, deliberately. See the note there.
        icon: Scale,
        label: "GR/IR Reconciliation",
        id: "gr-ir-finance",
        href: "/dashboard/gr-ir",
        hidden: !canSeeFinanceNav(user?.role),
      },
      {
        icon: Package,
        label: "Asset Rollforward",
        id: "asset-rollforward",
        href: "/dashboard/reports/asset-rollforward",
        hidden: !canSeeFinanceNav(user?.role) || !hasMod("assets"),
      },

      // Operational Reports — broader audience matching the underlying nav.
      {
        icon: Package,
        label: "Inventory Reports",
        id: "inventory-reports",
        href: "/dashboard/reports/inventory",
        hidden: !canSeeInventoryNav(user?.role),
      },
      {
        icon: ShoppingBag,
        label: "Sales Reports",
        id: "sales-reports",
        href: "/dashboard/reports/sales",
        hidden: !canSeeSalesNav(user?.role),
      },
      {
        icon: ShoppingCart,
        label: "Purchase Report",
        id: "purchase-report",
        href: "/dashboard/reports/purchases",
        hidden: !canSeePurchasesNav(user?.role),
      },
    ],
  },

  // ============================================
  // QSL ERP MODULES — added verbatim from the teammate's branch.
  // Their pages render through components/erp-ui.jsx, which is a
  // self-contained inline-styled kit; see the note at the top of that
  // file. Kept exactly as written so their work lands unchanged.
  // ============================================
  {
    type: "group",
    label: "Technical",
    icon: FlaskConical,
    id: "technical",
    defaultOpen: false,
    items: [
      // In the order the work flows (the Service Desk ticket-to-invoice
      // workflow): a request comes in at the desk, is assigned, worked and
      // reported, uses resources, and the report is signed off.
      { icon: LifeBuoy, label: "Service desk", step: 1, id: "technical-tickets", href: "/dashboard/technical/tickets" },
      { icon: ClipboardList, label: "My work", step: 2, id: "technical-my-work", href: "/dashboard/technical/my-work" },
      { icon: FileText, label: "New report", step: 3, id: "technical-new", href: "/dashboard/technical/new" },
      { icon: FlaskConical, label: "Calibration (17025)", step: 4, id: "calibration", href: "/dashboard/calibration" },
      { icon: Search, label: "Inspection (17020)", step: 5, id: "inspection", href: "/dashboard/inspection" },
      { icon: CalendarCheck, label: "Resources", step: 6, id: "technical-resources", href: "/dashboard/technical/resources" },
      { icon: List, label: "Report registry", step: 7, id: "technical-registry", href: "/dashboard/technical" },
    ],
  },
  {
    type: "group",
    label: "Operations",
    icon: Truck,
    id: "operations",
    defaultOpen: false,
    items: [
      { icon: Truck, label: "Fleet", id: "fleet", href: "/dashboard/fleet" },
    ],
  },
  {
    // QaliFleet: the office side of the QaliFleet phone app — what drivers
    // record, the approvals waiting on the office, the phones and the fleet
    // setup the phones start from. Its own module, apart from Operations →
    // Fleet. Roles: lib/mobile/fleet.ts.
    type: "group",
    label: "QaliFleet",
    icon: Smartphone,
    id: "qalifleet",
    defaultOpen: false,
    hidden: !canSeeQaliFleet(String(user?.role ?? "")),
    items: [
      { icon: LayoutDashboard, label: "Overview", id: "qalifleet-overview", href: "/dashboard/qalifleet" },
      { icon: CheckSquare, label: "Approvals", id: "qalifleet-approvals", href: "/dashboard/qalifleet/approvals" },
      { icon: History, label: "Records", id: "qalifleet-records", href: "/dashboard/qalifleet/records" },
      {
        icon: KeyRound,
        label: "Phones & PINs",
        id: "qalifleet-phones",
        href: "/dashboard/qalifleet/phones",
        hidden: !canManageQaliFleet(String(user?.role ?? "")),
      },
      {
        icon: Settings,
        label: "Fleet setup",
        id: "qalifleet-setup",
        href: "/dashboard/qalifleet/setup",
        hidden: !canManageQaliFleet(String(user?.role ?? "")),
      },
    ],
  },
  {
    type: "group",
    label: "Quality & Compliance",
    icon: Award,
    id: "quality",
    defaultOpen: false,
    items: [
      { icon: Target, label: "Quality (QMS)", id: "qms", href: "/dashboard/qms" },
      { icon: ClipboardCheck, label: "Compliance", id: "compliance", href: "/dashboard/compliance" },
      { icon: BookOpen, label: "SOP Library", id: "sops", href: "/dashboard/sops" },
      { icon: HardHat, label: "HSE", id: "hse", href: "/dashboard/hse" },
    ],
  },
  {
    // ICT: service desk and the integration plumbing live together — the
    // department's "keep the lights on" bucket.
    type: "group",
    label: "IT & Support",
    icon: Plug,
    id: "it-service",
    defaultOpen: false,
    items: [
      // The Support desk runs the same workflow as the Technical service
      // desk: logged → triaged → assigned → worked → reviewed → confirmed by
      // the requester. Anyone raises a ticket from Shared Services → Help Desk.
      {
        icon: LifeBuoy,
        label: "Support desk",
        id: "support-desk",
        href: "/dashboard/support",
        hidden: !navRules.roleAllowed(user?.role, [...HELPDESK_WRITE_ROLES]) && !["it", "ict", "support", "customer service"].includes(String(user?.department ?? "").trim().toLowerCase()),
      },
      {
        icon: Plug,
        label: "Integrations",
        id: "integration-item",
        href: "/dashboard/integrations",
        hidden: user?.role !== "Admin" || !hasMod("integration"),
      },
    ],
  },
  {
    type: "group",
    label: "Pre-Sales & Shop",
    icon: Gavel,
    id: "presales",
    defaultOpen: false,
    items: [
      { icon: Gavel, label: "Bids & Pre-Sales", id: "bids", href: "/dashboard/bids" },
      { icon: Store, label: "Online Shop", id: "shop", href: "/dashboard/shop" },
      { icon: Link2, label: "Inter-Company", id: "inter-company", href: "/dashboard/inter-company" },
    ],
  },

  // ============================================
  // HUMAN RESOURCES
  // ============================================
  {
    type: "group",
    label: "Human Resources",
    icon: Briefcase,
    id: "hr",
    defaultOpen: user?.role === "HR Manager",
    hidden: !hasMod("hr"),
    // One list for the sidebar and the HR top bar (lib/nav/hr-nav.js), so the
    // two can never disagree again. Each section is a sub-group here and a tab
    // there.
    items: hrNavFor(user, (cap) => can(user, cap)).map((section) => ({
      type: "group",
      id: `hr-${section.id}`,
      label: section.label,
      icon: section.icon,
      items: section.items.map((item) => ({
        icon: item.icon,
        label: item.label,
        id: item.id,
        href: item.href,
      })),
    })),
  },

  // ============================================
  // SYSTEM ADMINISTRATION (no department)
  // ============================================
  // Company-wide configuration: users and access, the company record,
  // licensing and system settings. It used to be split across People, Company,
  // Licensing and Settings under the "HR & Admin" department, which put system
  // settings inside HR. It belongs to no department. The platform
  // administrator (SuperAdmin) holds all of it; a company Admin holds what
  // their capabilities and the company's licence allow. Settings that belong to
  // one module (HR's payroll rates, holidays, attendance) live in that module.
  {
    type: "group",
    label: "System Administration",
    icon: Settings,
    id: "system",
    defaultOpen: false,
    items: [
      {
        icon: Settings,
        label: "System Settings",
        id: "settings",
        href: "/dashboard/settings",
        hidden: !can(user, "system.settings"),
      },
      {
        icon: Users,
        label: "Users & Access",
        id: "users",
        href: "/dashboard/users",
        hidden: !can(user, "admin.manage"),
      },
      {
        icon: ShieldCheck,
        label: "Roles & Permissions",
        id: "roles",
        href: "/dashboard/settings/roles",
        hidden: !can(user, "system.settings"),
      },
      {
        icon: Wifi,
        label: "Remote access",
        id: "remote-access",
        href: "/dashboard/settings/remote-access",
        hidden: !can(user, "admin.manage"),
      },
      {
        icon: History,
        label: "Audit log",
        id: "audit-log",
        href: "/dashboard/settings/audit-log",
        hidden: !can(user, "admin.manage"),
      },
      {
        icon: DatabaseBackup,
        label: "Backups",
        id: "backups",
        href: "/dashboard/settings/backups",
        hidden: !can(user, "admin.manage"),
      },
      {
        icon: Building2,
        label: "Company Profile",
        id: "company",
        href: "/dashboard/company",
        hidden: !can(user, "admin.manage"),
      },
      {
        icon: Building2,
        label: "Companies",
        id: "companies",
        href: "/dashboard/admin/companies",
        hidden: !can(user, "company.create"),
      },
      {
        icon: KeyRound,
        label: "Licensing",
        id: "licensing",
        href: "/dashboard/licensing",
        hidden: !can(user, "licensing.manage"),
      },
    ],
  },
];
}; // end getNavigationGroups

// ============================================
// COMPONENTS
// ============================================

const NavGroup = ({ group, user, onItemClick, collapsed }) => {
  const pathname = usePathname();
  const [isOpen, setIsOpen] = useState(group.defaultOpen ?? false);

  // Check if any child is active. A child may itself be a nested sub-group
  // (e.g. Inventory under Finance), so recurse one level into its items.
  const itemIsActive = (item) => {
    if (item.hidden) return false;
    if (item.type === "group") {
      return (item.items || []).some(
        (sub) =>
          !sub.hidden &&
          (pathname === sub.href || pathname.startsWith(sub.href + "/")),
      );
    }
    return pathname === item.href || pathname.startsWith(item.href + "/");
  };
  const hasActiveChild = group.items?.some(itemIsActive);

  // Auto-open if has active child
  useEffect(() => {
    if (hasActiveChild) {
      setIsOpen(true);
    }
  }, [hasActiveChild]);

  const visibleItems = group.items?.filter((item) => !item.hidden) || [];

  if (visibleItems.length === 0) return null;

  // Collapsed: show group icon as a dropdown menu
  if (collapsed) {
    return (
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                className={clsx(
                  "w-full flex items-center justify-center p-2.5 rounded-lg text-sm font-medium transition-all duration-200",
                  "text-muted-foreground hover:bg-accent hover:text-foreground",
                  { "bg-accent/50 text-foreground": hasActiveChild }
                )}
              >
                <group.icon className="w-5 h-5 shrink-0" />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={8}>
            {group.label}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent side="right" align="start" className="w-48 bg-card border-border" sideOffset={8}>
          <DropdownMenuLabel className="text-xs text-muted-foreground">{group.label}</DropdownMenuLabel>
          <DropdownMenuSeparator className="bg-border" />
          {/* A nested sub-group (e.g. Inventory under Finance) can't open a
              second flyout cleanly inside a dropdown, so in the collapsed rail
              its leaves are flattened in under their own sub-heading. */}
          {visibleItems.flatMap((item) => {
            if (item.type === "group") {
              const subItems = (item.items || []).filter((s) => !s.hidden);
              if (subItems.length === 0) return [];
              return [
                <DropdownMenuSeparator key={`${item.id}-sep`} className="bg-border" />,
                <DropdownMenuLabel key={`${item.id}-label`} className="text-xs text-muted-foreground">
                  {item.label}
                </DropdownMenuLabel>,
                ...subItems.map((sub) => {
                  const isActive = pathname === sub.href;
                  return (
                    <DropdownMenuItem key={sub.id} asChild className={clsx("cursor-pointer", { "bg-yellow-500/10 text-yellow-600 dark:text-yellow-400": isActive })}>
                      <Link href={sub.href} onClick={() => onItemClick?.()} className="flex items-center gap-2">
                        <sub.icon className="w-4 h-4" />
                        <span>{sub.label}</span>
                        {sub.badge && (
                          <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded-md bg-yellow-500/20 text-yellow-600 dark:text-yellow-400 font-medium">
                            {sub.badge}
                          </span>
                        )}
                      </Link>
                    </DropdownMenuItem>
                  );
                }),
              ];
            }
            const isActive = pathname === item.href;
            return [
              <DropdownMenuItem key={item.id} asChild className={clsx("cursor-pointer", { "bg-yellow-500/10 text-yellow-600 dark:text-yellow-400": isActive })}>
                <Link href={item.href} onClick={() => onItemClick?.()} className="flex items-center gap-2">
                  <item.icon className="w-4 h-4" />
                  <span>{item.label}</span>
                  {item.badge && (
                    <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded-md bg-yellow-500/20 text-yellow-600 dark:text-yellow-400 font-medium">
                      {item.badge}
                    </span>
                  )}
                </Link>
              </DropdownMenuItem>,
            ];
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
    <div className="space-y-1">
      {/* Group Header */}
      <button
        onClick={() => setIsOpen(!isOpen)}
        className={clsx(
          "w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200",
          "text-muted-foreground hover:bg-accent hover:text-foreground",
          {
            "bg-accent/50 text-foreground": hasActiveChild,
          }
        )}
      >
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <group.icon className="w-5 h-5 shrink-0" />
          <span className="min-w-0 text-left leading-tight">{group.label}</span>
          {group.badge && (
            <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-md bg-yellow-500 text-black font-bold">
              {group.badge}
            </span>
          )}
        </div>
        {isOpen ? (
          <ChevronDown className="w-4 h-4 shrink-0 transition-transform" />
        ) : (
          <ChevronRight className="w-4 h-4 shrink-0 transition-transform" />
        )}
      </button>

      {/* Group Items - Animated collapse via grid-template-rows (0fr→1fr):
          CONTENT-SIZED, so nothing can ever be clipped. This replaces two
          generations of max-height math — the fixed max-h-96 clipped
          Reports' tail, then the computed items×40px clipped again
          whenever a long label wrapped to two lines (e.g. "Stock
          Requests" under Inventory at certain widths). */}
      <div
        className={clsx(
          "ml-3 pl-3 border-l-2 border-border grid transition-[grid-template-rows,opacity] duration-200",
          isOpen
            ? "grid-rows-[1fr] opacity-100"
            : "grid-rows-[0fr] opacity-0"
        )}
      >
        <div className="min-h-0 space-y-0.5 overflow-hidden">
          {visibleItems.map((item) =>
            item.type === "group" ? (
              <NavGroup
                key={item.id}
                group={item}
                user={user}
                onItemClick={onItemClick}
                collapsed={false}
              />
            ) : (
              <NavItem key={item.id} item={item} onItemClick={onItemClick} />
            ),
          )}
        </div>
      </div>
    </div>
  );
};

const NavItem = ({ item, onItemClick, collapsed }) => {
  const pathname = usePathname();

  const isActive = (itemId, itemHref) => {
    if (itemId === "dashboard") {
      return pathname === "/dashboard";
    }
    return pathname === itemHref;
  };

  const active = isActive(item.id, item.href);

  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            href={item.href}
            onClick={() => onItemClick?.()}
            className={clsx(
              "group w-full flex items-center justify-center p-2.5 rounded-lg text-sm font-medium transition-all duration-200",
              {
                "bg-yellow-500 text-black shadow-sm hover:shadow-md": active,
                "text-muted-foreground hover:bg-accent hover:text-foreground": !active,
              }
            )}
          >
            <item.icon
              className={clsx("w-5 h-5 transition-transform group-hover:scale-110", {
                "text-black": active,
              })}
            />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>
          {item.label}
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <Link
      href={item.href}
      onClick={() => onItemClick?.()}
      className={clsx(
        "group w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200",
        {
          "bg-yellow-500 text-black shadow-sm hover:shadow-md": active,
          "text-muted-foreground hover:bg-accent hover:text-foreground":
            !active,
        }
      )}
    >
      {item.step ? (
        // A step in a process: the number says what comes first.
        <span
          className={clsx(
            "flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold",
            active ? "bg-black/15 text-black" : "bg-muted-foreground/15 text-muted-foreground",
          )}
          aria-label={`Step ${item.step}`}
        >
          {item.step}
        </span>
      ) : (
        <item.icon
          className={clsx("w-4 h-4 transition-transform group-hover:scale-110", {
            "text-black": active,
          })}
        />
      )}
      <span
        className={clsx("font-medium", {
          "text-black": active,
        })}
      >
        {item.label}
      </span>
      {item.badge && (
        <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded-md bg-yellow-500/20 text-yellow-600 dark:text-yellow-400 font-medium">
          {item.badge}
        </span>
      )}
    </Link>
  );
};

// ============================================
// MAIN SIDEBAR CONTENT
// ============================================
export const SidebarContentGrouped = ({ onItemClick, user, collapsed }) => {
  const navigationGroups = getNavigationGroups(user);
  const { setOpen: openCommandPalette } = useCommandPalette();

  return (
    <TooltipProvider delayDuration={0}>
      <div className="flex flex-col h-full bg-card overflow-hidden">
        {/* Logo */}
        <div className={clsx("border-b border-border", collapsed ? "p-3" : "p-4 md:p-5")}>
          <Link
            href="/dashboard"
            className="flex items-center group"
            onClick={() => onItemClick?.()}
          >
            {collapsed ? (
              <QaliSuiteIcon className="w-10 h-10 group-hover:scale-105 transition-transform" />
            ) : (
              <QaliSuiteMark size="md" subtitle="ERP System" className="group-hover:scale-[1.02] transition-transform" />
            )}
          </Link>
        </div>

        {/* Navigation */}
        <nav className={clsx("flex-1 space-y-1 overflow-y-auto", collapsed ? "p-2" : "p-3 md:p-4")}>
          {/* Search */}
          {collapsed ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={() => openCommandPalette(true)}
                  className="group w-full flex items-center justify-center p-2.5 rounded-lg text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-all duration-200"
                >
                  <Search className="w-5 h-5 transition-transform group-hover:scale-110" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8}>
                Search
              </TooltipContent>
            </Tooltip>
          ) : (
            <button
              onClick={() => openCommandPalette(true)}
              className="group w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-all duration-200"
            >
              <Search className="w-4 h-4 transition-transform group-hover:scale-110" />
              <span>Search</span>
            </button>
          )}

          {(() => {
            const renderEntry = (navItem) => {
              if (navItem.hidden) return null;
              if (navItem.type === "single") {
                return (
                  <NavItem
                    key={navItem.id}
                    item={navItem}
                    onItemClick={onItemClick}
                    collapsed={collapsed}
                  />
                );
              }
              if (navItem.type === "group") {
                return (
                  <NavGroup
                    key={navItem.id}
                    group={navItem}
                    user={user}
                    onItemClick={onItemClick}
                    collapsed={collapsed}
                  />
                );
              }
              return null;
            };

            // THE SIDEBAR IS THE DEPARTMENTS. Each department is one collapsible
            // group that opens to its real modules. A module keeps the exact
            // gate it had as a free-standing group: when a functional group is
            // dissolved into its department, that group's own `hidden` is OR-ed
            // into each of its items, so nothing a role could not see before
            // becomes visible now. A department with no visible module for this
            // role is dropped whole — so a Storekeeper sees only the departments
            // they actually work in.
            const asItem = (g) => ({
              icon: g.icon,
              label: g.label,
              id: g.id,
              href: g.href,
              badge: g.badge,
              hidden: g.hidden,
            });

            // A department entry is visible to this role when it has at least
            // one visible leaf, or a nested sub-group with a visible leaf.
            const entryVisible = (it) => {
              if (it.type === "group") {
                return (it.items || []).some((s) => !s.hidden);
              }
              return !it.hidden;
            };

            const deptGroups = DEPARTMENTS.map((dept) => {
              const members = navigationGroups.filter(
                (g) => departmentOf(g.id) === dept.slug,
              );
              // A `single` collapses to one leaf; a plain functional group is
              // dissolved into its department (its items inherit its `hidden`);
              // a group flagged `nested` (Inventory under Finance) is kept whole
              // as its own collapsible sub-group so stock reads as one thing.
              const modules = members.flatMap((g) => {
                if (g.type === "single") return [{ ...asItem(g), order: g.order }];
                const hideAll = Boolean(g.hidden);
                const items = (g.items || []).map((it) => ({
                  ...it,
                  order: it.order ?? g.order,
                  hidden: hideAll || Boolean(it.hidden),
                  // A sub-group inside this group: its leaves are hidden with
                  // the group, or the role would see them through it.
                  ...(it.type === "group"
                    ? { items: (it.items || []).map((x) => ({ ...x, hidden: hideAll || Boolean(it.hidden) || Boolean(x.hidden) })) }
                    : {}),
                }));
                if (g.nested) {
                  return [
                    {
                      type: "group",
                      id: g.id,
                      label: g.label,
                      icon: g.icon,
                      defaultOpen: g.defaultOpen ?? false,
                      order: g.order,
                      items,
                    },
                  ];
                }
                return items;
              }).sort((x, y) => (x.order ?? 50) - (y.order ?? 50));
              // No per-department dashboard: there is one overall dashboard
              // (the logo and the dashboard link both go to /dashboard). A
              // department group opens straight to its modules.
              return {
                type: "group",
                id: `dept-${dept.slug}`,
                label: dept.label,
                icon: dept.icon,
                defaultOpen: false,
                items: modules,
              };
            }).filter((dg) =>
              // Show the department only if at least one module is visible.
              dg.items.some(entryVisible),
            );

            // Everything with no department: the Dashboard home and the Shared
            // Services group render as-is; any exec-only singles (Executive,
            // KPIs) sit after the departments.
            const dashboardEntry = navigationGroups.find(
              (g) => g.id === "dashboard",
            );
            const sharedEntry = navigationGroups.find((g) => g.id === "shared");
            const extraTop = navigationGroups.filter(
              (g) =>
                !departmentOf(g.id) &&
                !["dashboard", "shared", "system"].includes(g.id),
            );

            // Order: the Dashboard (built for this person's role), then the
            // Shared Services everyone uses, then the departments, then the
            // exec extras and System Administration, each set apart by a
            // hairline. System Administration is no department's: it was under
            // "HR & Admin", which put company-wide settings inside HR.
            const systemEntry = navigationGroups.find((g) => g.id === "system");
            return (
              <>
                {dashboardEntry && renderEntry(dashboardEntry)}
                {sharedEntry && renderEntry(sharedEntry)}
                <div className="mt-2 space-y-1 border-t border-border/60 pt-2">
                  {deptGroups.map((dg) => (
                    <NavGroup
                      key={dg.id}
                      group={dg}
                      user={user}
                      onItemClick={onItemClick}
                      collapsed={collapsed}
                    />
                  ))}
                </div>
                {extraTop.length > 0 && (
                  <div className="mt-2 space-y-1 border-t border-border/60 pt-2">
                    {extraTop.map(renderEntry)}
                  </div>
                )}
                {systemEntry && entryVisible(systemEntry) && (
                  <div className="mt-2 space-y-1 border-t border-border/60 pt-2">
                    {renderEntry(systemEntry)}
                  </div>
                )}
              </>
            );
          })()}
        </nav>

        {/* Clock In/Out */}
        <SidebarClockWidget collapsed={collapsed} />

        {/* Theme Toggle */}
        {!collapsed && <NextThemeToggler />}

        {/* User Profile */}
        <div className={clsx("border-t border-border bg-muted/30", collapsed ? "p-2" : "p-4")}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              {collapsed ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button className="w-full flex items-center justify-center hover:bg-accent p-2 rounded-lg transition-all duration-200">
                      <Avatar className="w-8 h-8 ring-2 ring-border">
                        <AvatarImage
                          src={user?.image || "https://github.com/shadcn.png"}
                          alt={user?.name}
                        />
                        <AvatarFallback className="bg-yellow-500 text-black font-bold text-xs">
                          {getInitials(user?.name)}
                        </AvatarFallback>
                      </Avatar>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="right" sideOffset={8}>
                    {user?.name}
                  </TooltipContent>
                </Tooltip>
              ) : (
                <button className="w-full flex items-center gap-3 hover:bg-accent p-2.5 rounded-lg transition-all duration-200">
                  <Avatar className="w-10 h-10 ring-2 ring-border">
                    <AvatarImage
                      src={user?.image || "https://github.com/shadcn.png"}
                      alt={user?.name}
                    />
                    <AvatarFallback className="bg-yellow-500 text-black font-bold">
                      {getInitials(user?.name)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex-1 min-w-0 text-left">
                    <p className="text-sm font-semibold text-foreground truncate">
                      {user?.name}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {user?.role || "Employee"}
                    </p>
                  </div>
                </button>
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align={collapsed ? "start" : "start"}
              side={collapsed ? "right" : "top"}
              className="w-64 bg-card border-border"
              sideOffset={5}
            >
              <DropdownMenuLabel>
                <div className="flex items-center gap-3 pb-2">
                  <Avatar className="w-12 h-12 ring-2 ring-border">
                    <AvatarImage
                      src={user?.image || "https://github.com/shadcn.png"}
                      alt={user?.name}
                    />
                    <AvatarFallback className="bg-yellow-500 text-black font-bold">
                      {getInitials(user?.name)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-foreground truncate">
                      {user?.name}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {user?.email}
                    </p>
                    <p className="text-xs font-medium text-yellow-600 dark:text-yellow-500 truncate mt-1">
                      {user?.role || "Employee"}
                    </p>
                  </div>
                </div>
              </DropdownMenuLabel>

              <DropdownMenuSeparator className="bg-border" />

              <DropdownMenuItem
                asChild
                className="cursor-pointer focus:bg-accent focus:text-accent-foreground"
              >
                <Link href="/dashboard/profile" className="flex items-center">
                  <User className="mr-2 h-4 w-4" />
                  <span>Profile</span>
                </Link>
              </DropdownMenuItem>

              {can(user, "system.settings") && (
                <DropdownMenuItem
                  asChild
                  className="cursor-pointer focus:bg-accent focus:text-accent-foreground"
                >
                  <Link href="/dashboard/settings" className="flex items-center">
                    <Settings className="mr-2 h-4 w-4" />
                    <span>System Settings</span>
                  </Link>
                </DropdownMenuItem>
              )}

              <DropdownMenuSeparator className="bg-border" />

              <DropdownMenuItem
                className="text-destructive focus:text-destructive focus:bg-destructive/10 cursor-pointer"
                asChild
              >
                <form action={logout} className="w-full">
                  <button
                    className="w-full flex items-center text-left"
                    type="submit"
                  >
                    <LogOut className="mr-2 h-4 w-4" />
                    <span>Log out</span>
                  </button>
                </form>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </TooltipProvider>
  );
};
