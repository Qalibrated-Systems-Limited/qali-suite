"use client";

import * as React from "react";
import { Check, ChevronsUpDown, ChevronRight, ChevronLeft, Plus, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

/**
 * CategoryCombobox - Searchable category selector
 *
 * IT CAN ALSO CREATE ONE. Category is required on step one of the product
 * wizard, and the list starts empty on a new tenant — so without this the
 * first product could not be filed without abandoning the wizard, visiting
 * /dashboard/categories, and starting the form again. Typing a name that
 * matches nothing offers it as a new category, in place.
 *
 * `onCreate` is optional: the combobox is a plain picker wherever it is not
 * passed, which is what the read-only and filter uses want.
 */
export function CategoryCombobox({
  value,
  onChange,
  name = "category",
  placeholder = "Select category...",
  disabled = false,
  error,
  required = false,
  categories = [],
  onCreate,
}) {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState("");

  // Parent first: the list opens on the top-level categories; one with
  // sub-categories opens to them. Typing searches everything, once each,
  // labelled with its parent so two "Spares" can be told apart.
  const [browse, setBrowse] = React.useState(null);
  const unique = React.useMemo(() => {
    const seen = new Set();
    return categories.filter((c) => c?._id && !seen.has(c._id) && seen.add(c._id));
  }, [categories]);
  const byId = React.useMemo(() => new Map(unique.map((c) => [c._id, c])), [unique]);
  const childrenOf = React.useMemo(() => {
    const m = new Map();
    for (const c of unique) {
      const p = c.parent && byId.has(c.parent) ? c.parent : null;
      if (!m.has(p)) m.set(p, []);
      m.get(p).push(c);
    }
    for (const list of m.values()) list.sort((a, b) => String(a.name).localeCompare(String(b.name)));

    return m;
  }, [unique, byId]);
  // Some callers pass names that already carry the path ("A > B").
  const leaf = (c) => String(c?.name ?? "").split(" > ").pop();
  const pathOf = (c) => {
    const names = [];
    for (let p = c.parent && byId.get(c.parent); p && names.length < 6; p = p.parent && byId.get(p.parent)) names.unshift(leaf(p));
    return names.join(" › ");
  };
  const browsing = browse ? byId.get(browse) : null;
  const searching = search.trim().length > 0;
  const listed = searching ? unique : childrenOf.get(browse) ?? [];

  // Find selected category name
  const selectedCategory = byId.get(value);

  // Handle selection
  const handleSelect = (categoryId) => {
    // Toggle off if same value selected
    const newValue = categoryId === value ? "" : categoryId;
    const selected = categories.find((cat) => cat._id === newValue);
    onChange?.(newValue, selected ?? null);
    setOpen(false);
  };

  const typed = search.trim();
  // Case-insensitively, because "Tools" and "tools" are the same category to
  // the person typing, and offering to create the second one is a trap.
  const exists = unique.some(
    (cat) => cat.name?.trim().toLowerCase() === typed.toLowerCase(),
  );
  const canOffer = Boolean(onCreate) && typed.length >= 2 && !exists;

  const handleCreate = async () => {
    if (!canOffer || creating) return;
    setCreating(true);
    setCreateError("");
    try {
      const created = await onCreate(typed);
      if (created?._id) {
        // Selected as well as created: the point of the shortcut is that the
        // field is filled when the popover closes, not that a name exists
        // somewhere and still has to be picked.
        onChange?.(created._id, created);
        setSearch("");
        setOpen(false);
      } else {
        setCreateError(created?.error || "Could not create that category.");
      }
    } catch (e) {
      setCreateError(e?.message || "Could not create that category.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="relative">
      {/* Hidden input for form submission */}
      <input type="hidden" name={name} value={value || ""} />

      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setSearch("");
            setCreateError("");
            setBrowse(null);
          }
        }}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-required={required}
            disabled={disabled}
            className={cn(
              "w-full justify-between font-normal",
              !value && "text-muted-foreground",
              error && "border-red-500 focus:ring-red-500"
            )}
          >
            <span className="truncate">
              {selectedCategory ? (
                <>
                  {pathOf(selectedCategory) && (
                    <span className="text-muted-foreground">{pathOf(selectedCategory)} › </span>
                  )}
                  {leaf(selectedCategory)}
                </>
              ) : (
                placeholder
              )}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>

        <PopoverContent
          className="w-[var(--radix-popover-trigger-width)] p-0"
          align="start"
        >
          <Command>
            <CommandInput
              placeholder={
                onCreate ? "Search or type a new name..." : "Search categories..."
              }
              value={search}
              onValueChange={setSearch}
            />
            <CommandList>
              {/*
                CommandEmpty renders only when nothing matches, which is
                exactly when the create row matters most — but it is not the
                ONLY time it should appear: "Tool" matching "Tooling" is a
                match, and the user may still mean a new "Tool". So the offer
                lives in its own always-mounted group below, and the empty
                state carries the message alone.
              */}
              <CommandEmpty>
                {onCreate
                  ? "No match — type a name to create one."
                  : "No categories found."}
              </CommandEmpty>
              {!searching && browsing && (
                <CommandGroup>
                  <CommandItem value="__back" onSelect={() => setBrowse(browsing.parent && byId.has(browsing.parent) ? browsing.parent : null)}>
                    <ChevronLeft className="mr-2 h-4 w-4" />
                    {pathOf(browsing) ? `Back to ${pathOf(browsing).split(" › ").pop()}` : "All categories"}
                  </CommandItem>
                  <CommandItem value={`__self ${browsing._id}`} onSelect={() => handleSelect(browsing._id)}>
                    <Check className={cn("mr-2 h-4 w-4", value === browsing._id ? "opacity-100" : "opacity-0")} />
                    <span className="font-medium">All of {leaf(browsing)}</span>
                  </CommandItem>
                </CommandGroup>
              )}
              <CommandGroup heading={searching ? undefined : browsing ? leaf(browsing) : "Categories"}>
                {listed.map((category) => {
                  const kids = childrenOf.get(category._id)?.length ?? 0;
                  const path = searching ? pathOf(category) : "";
                  return (
                    <CommandItem
                      key={category._id}
                      // Name and parent path for search; _id for the value.
                      value={`${category.name} ${path} ${category._id}`}
                      onSelect={() => (!searching && kids ? setBrowse(category._id) : handleSelect(category._id))}
                    >
                      <Check
                        className={cn(
                          "mr-2 h-4 w-4 shrink-0",
                          value === category._id ? "opacity-100" : "opacity-0"
                        )}
                      />
                      <span className="truncate">
                        {path && <span className="text-muted-foreground">{path} › </span>}
                        {leaf(category)}
                      </span>
                      {!searching && kids > 0 && (
                        <span className="ml-auto flex items-center gap-1 pl-2 text-xs text-muted-foreground">
                          {kids}
                          <ChevronRight className="h-3.5 w-3.5" />
                        </span>
                      )}
                    </CommandItem>
                  );
                })}
              </CommandGroup>

              {canOffer && (
                <CommandGroup forceMount>
                  <CommandItem
                    // `forceMount` + a value that always matches the query, so
                    // Command's own filtering cannot hide the create row —
                    // it is the one item that must survive a search matching
                    // nothing.
                    forceMount
                    value={typed}
                    disabled={creating}
                    onSelect={handleCreate}
                  >
                    {creating ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Plus className="mr-2 h-4 w-4" />
                    )}
                    Create &ldquo;{typed}&rdquo;
                  </CommandItem>
                </CommandGroup>
              )}
            </CommandList>
          </Command>
          {createError && (
            <p className="border-t px-3 py-2 text-sm text-red-500">
              {createError}
            </p>
          )}
        </PopoverContent>
      </Popover>

      {error && <p className="mt-1 text-sm text-red-500">{error}</p>}
    </div>
  );
}

export default CategoryCombobox;
