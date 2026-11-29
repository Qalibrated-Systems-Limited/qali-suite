import { Suspense } from "react";
import Link from "next/link";
import { Plus, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AccountsListServer,
  AccountsListSkeleton,
} from "../components/AccountServerComponents";
import ChartImportExport from "../components/ChartImportExport";

export const metadata = {
  title: "Chart of Accounts | ERP System",
  description: "Manage your chart of accounts",
};

export default async function AccountsPage() {
  return (
    <div className="flex flex-col gap-6 p-4 sm:p-6 lg:p-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight">Chart of Accounts</h1>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <ChartImportExport />
          <Button asChild size="sm" variant="outline">
            <Link href="/dashboard/accounts/opening-balances">
              <Scale className="h-3.5 w-3.5 mr-1.5" />
              Opening Balances
            </Link>
          </Button>
          <Button asChild size="sm">
            <Link href="/dashboard/accounts/create">
              <Plus className="h-3.5 w-3.5 mr-1.5" />
              New Account
            </Link>
          </Button>
        </div>
      </div>

      {/* Type cards, search and the tree — the cards filter the tree. */}
      <Suspense fallback={<AccountsListSkeleton />}>
        <AccountsListServer />
      </Suspense>
    </div>
  );
}
