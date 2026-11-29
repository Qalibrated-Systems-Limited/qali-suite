import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import AccountsListClient from "./accountsList";
import { getAccountsGroupedPg } from "@/app/db/actions/journal-actions";

// ============================================
// ACCOUNTS LIST SERVER (Async Server Component)
// ============================================

export async function AccountsListServer() {
  const accountsGrouped = await getAccountsGroupedPg();

  return <AccountsListClient accountsGrouped={accountsGrouped} />;
}

// ============================================
// ACCOUNTS LIST SKELETON
// ============================================

export function AccountsListSkeleton() {
  return (
    <div className="space-y-4">
      {/* Accordion items skeleton */}
      {[...Array(5)].map((_, index) => (
        <div key={index} className="border rounded-lg">
          <div className="p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Skeleton className="h-6 w-20" />
              <Skeleton className="h-4 w-24" />
            </div>
            <Skeleton className="h-4 w-4" />
          </div>
          {index < 2 && (
            <div className="px-4 pb-4">
              <Card>
                <CardContent className="p-0">
                  <div className="border-b p-4">
                    <div className="flex gap-8">
                      <Skeleton className="h-4 w-24" />
                      <Skeleton className="h-4 w-20" />
                      <Skeleton className="h-4 w-16" />
                      <Skeleton className="h-4 w-20" />
                      <Skeleton className="h-4 w-16" />
                    </div>
                  </div>
                  {[...Array(4)].map((_, rowIndex) => (
                    <div
                      key={rowIndex}
                      className="border-b p-4 flex items-center gap-8"
                    >
                      <div className="flex items-center gap-2 flex-1">
                        <Skeleton className="h-4 w-4" />
                        <div className="space-y-1">
                          <Skeleton className="h-4 w-16" />
                          <Skeleton className="h-3 w-32" />
                        </div>
                      </div>
                      <Skeleton className="h-5 w-16" />
                      <Skeleton className="h-5 w-12" />
                      <Skeleton className="h-4 w-20" />
                      <Skeleton className="h-5 w-14" />
                      <Skeleton className="h-8 w-8" />
                    </div>
                  ))}
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
