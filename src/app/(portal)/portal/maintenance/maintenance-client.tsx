"use client";

import { useState } from "react";
import {
  Upload,
  Mail,
  FileText,
  CalendarDays,
  AlertTriangle,
  DollarSign,
  SlidersHorizontal,
  ArrowUpDown,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { MAINTENANCE_CATEGORIES, mailBroker, money, type MaintenanceRecord, type Spent } from "@/lib/portal/records";
import { cn } from "@/lib/utils";

const ALL = "All Records";
const TABS = [ALL, ...MAINTENANCE_CATEGORIES, "Other"];

const BADGE_COLORS: Record<string, string> = {
  Engine: "bg-orange-500/20 text-orange-400",
  "Hull & Paint": "bg-cyan-500/20 text-cyan-400",
  Electrical: "bg-emerald-500/20 text-emerald-400",
};

/* ───── Component ───── */

export default function MaintenanceClient({
  records,
  spent,
}: {
  /** Null when the records could not be loaded. */
  records: MaintenanceRecord[] | null;
  spent: Spent | null;
}) {
  const [activeTab, setActiveTab] = useState(ALL);
  const [upcomingOnly, setUpcomingOnly] = useState(false);
  const [oldestFirst, setOldestFirst] = useState(false);

  const all = records ?? [];
  const noCost = spent?.withoutCost ?? 0;
  const stats: { icon: LucideIcon; value: string | null; label: string; note?: string; iconColor: string; iconBg: string }[] = [
    { icon: FileText, value: records && String(all.length), label: "Total Records", iconColor: "text-blue-400", iconBg: "bg-blue-400/10" },
    { icon: CalendarDays, value: records && String(all.filter((r) => r.upcoming).length), label: "Upcoming", iconColor: "text-emerald-400", iconBg: "bg-emerald-400/10" },
    // Records have no done or overdue field, so a count here would be a guess.
    { icon: AlertTriangle, value: "Not tracked yet", label: "Overdue", iconColor: "text-yellow-400", iconBg: "bg-yellow-400/10" },
    { icon: DollarSign, value: spent && money(spent.total), label: "Total Spent YTD", note: noCost > 0 ? `${noCost} ${noCost === 1 ? "record has" : "records have"} no cost` : undefined, iconColor: "text-purple-400", iconBg: "bg-purple-400/10" },
  ];

  const filtered = all
    .filter((r) => (activeTab === ALL || r.category === activeTab) && (!upcomingOnly || r.upcoming))
    .sort((a, b) => a.day.localeCompare(b.day) * (oldestFirst ? 1 : -1));
  const grouped = new Map<string, MaintenanceRecord[]>();
  for (const rec of filtered) grouped.set(rec.month, [...(grouped.get(rec.month) ?? []), rec]);

  return (
    <div className="mx-auto max-w-7xl">
      {/* Header */}
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-[family-name:var(--font-cormorant)] text-3xl font-semibold text-text-primary">
            Maintenance Records
          </h1>
          <p className="mt-1 text-sm text-text-secondary">
            Track all service history, invoices, and receipts for your vessel
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-pressed={upcomingOnly}
            onClick={() => setUpcomingOnly(!upcomingOnly)}
            className={cn("flex items-center gap-2 rounded-lg border border-border bg-bg-card px-4 py-2.5 text-sm transition-colors hover:bg-bg-card-hover", upcomingOnly ? "text-gold" : "text-text-secondary hover:text-text-primary")}
          >
            <SlidersHorizontal className="h-4 w-4" />
            {upcomingOnly ? "Upcoming only" : "Filter"}
          </button>
          <button
            type="button"
            onClick={() => setOldestFirst(!oldestFirst)}
            className="flex items-center gap-2 rounded-lg border border-border bg-bg-card px-4 py-2.5 text-sm text-text-secondary transition-colors hover:bg-bg-card-hover hover:text-text-primary"
          >
            <ArrowUpDown className="h-4 w-4" />
            {oldestFirst ? "Oldest first" : "Sort by Date"}
          </button>
        </div>
      </div>

      {/* Records zone. Nothing stores a client's upload yet, so it goes by email. */}
      <div className="mb-8 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-border bg-bg-card/50 px-6 py-12 text-center">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-blue-400/10">
          <Upload className="h-6 w-6 text-blue-400" />
        </div>
        <p className="text-lg font-medium text-text-primary">
          Send Us Your Maintenance Records
        </p>
        <p className="mt-1 max-w-md text-sm text-text-secondary">
          Uploading here is not available yet. Email your invoices, receipts,
          service reports, and photos to Gray Yachts.
        </p>
        <div className="mt-5 flex items-center gap-3">
          <a
            href={mailBroker("Maintenance records for my yacht")}
            className="flex items-center gap-2 rounded-lg bg-gold px-5 py-2.5 text-sm font-medium text-bg-primary transition-colors hover:bg-gold-hover"
          >
            <Mail className="h-4 w-4" />
            Email Records
          </a>
        </div>
      </div>

      {/* Stats Row */}
      <div className="mb-8 grid grid-cols-2 gap-5 md:grid-cols-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="rounded-xl border border-border bg-bg-card p-5"
            >
              <div className="mb-3 flex items-center justify-between">
                <div
                  className={cn(
                    "flex h-10 w-10 items-center justify-center rounded-lg",
                    stat.iconBg
                  )}
                >
                  <Icon className={cn("h-5 w-5", stat.iconColor)} />
                </div>
              </div>
              <p
                className={cn(
                  /^[$\d]/.test(stat.value ?? "") ? "text-2xl font-semibold text-text-primary" : "py-1.5 text-sm text-text-secondary"
                )}
              >
                {stat.value ?? "Can't load right now"}
              </p>
              <p className="mt-0.5 text-sm text-text-secondary">
                {stat.label}
              </p>
              {stat.note && <p className="mt-0.5 text-xs text-text-secondary">{stat.note}</p>}
            </div>
          );
        })}
      </div>

      {/* Filter Tabs */}
      <div className="mb-8 flex items-center gap-1 overflow-x-auto rounded-xl border border-border bg-bg-card p-1.5">
        {TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            aria-pressed={activeTab === tab}
            onClick={() => setActiveTab(tab)}
            className={cn(
              "flex shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors",
              activeTab === tab
                ? "bg-gold-muted text-gold"
                : "text-text-secondary hover:bg-bg-card-hover hover:text-text-primary"
            )}
          >
            {tab}
            {tab === ALL && records && (
              <span
                className={cn(
                  "flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold",
                  activeTab === tab
                    ? "bg-gold/20 text-gold"
                    : "bg-border text-text-secondary"
                )}
              >
                {all.length}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Maintenance Record Groups */}
      {filtered.length === 0 && (
        <div className="rounded-xl border border-dashed border-border bg-bg-card/50 px-6 py-12 text-center">
          <p className="text-sm text-text-primary">
            {records === null
              ? "Your maintenance records can't be loaded right now."
              : all.length > 0
                ? "No records match this filter."
                : "No maintenance records under your login."}
          </p>
        </div>
      )}
      <div className="space-y-10">
        {[...grouped].map(([groupName, recs]) => (
          <section key={groupName}>
            <div className="mb-4 flex items-center gap-2.5">
              <span
                className="h-2.5 w-2.5 rounded-full bg-gold"
              />
              <h2 className="font-[family-name:var(--font-cormorant)] text-xl font-semibold text-text-primary">
                {groupName}
              </h2>
            </div>

            <div className="space-y-4">
              {recs.map((rec) => {
                return (
                  <div
                    key={rec.id}
                    className="overflow-hidden rounded-xl border border-border bg-bg-card transition-colors"
                  >
                    <div className="flex flex-col sm:flex-row">
                      {/* Content */}
                      <div className="flex-1 p-5">
                        {/* Badge + date row */}
                        <div className="mb-2 flex items-center gap-2">
                          <span
                            className={cn(
                              "rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                              BADGE_COLORS[rec.category] ?? "bg-blue-400/20 text-blue-400"
                            )}
                          >
                            {rec.category}
                          </span>
                          {rec.upcoming && (
                            <span
                              className={cn(
                                "rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                                "bg-gold-muted text-gold"
                              )}
                            >
                              Upcoming
                            </span>
                          )}
                          <span className="ml-auto text-xs text-text-secondary">
                            {[rec.vesselName, rec.date].filter(Boolean).join(" \u00b7 ")}
                          </span>
                        </div>

                        {/* Title */}
                        <h3 className="text-base font-semibold text-text-primary">
                          {rec.title}
                        </h3>

                        {/* Description */}
                        <p className="mt-1 text-sm leading-relaxed text-text-secondary">
                          {rec.description ?? "No description on file."}
                        </p>

                        {/* Tech + cost */}
                        <div className="mt-4 flex items-center gap-5 text-xs text-text-secondary">
                          <span className="flex items-center gap-1.5">
                            <Wrench className="h-3.5 w-3.5" />
                            {rec.technician ?? "Not on file"}
                          </span>
                          <span className="flex items-center gap-1.5">
                            <DollarSign className="h-3.5 w-3.5" />
                            {money(rec.cost)}
                          </span>
                        </div>
                      </div>

                      {/* Preview card */}
                      <div className="flex shrink-0 flex-col items-center justify-center border-border max-sm:border-t sm:w-52 sm:border-l border-border bg-bg-secondary/50 p-5">
                        <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-lg bg-bg-card">
                          <FileText className="h-6 w-6 text-text-secondary" />
                        </div>
                        <p className="text-xs text-text-secondary">
                          No invoice on file
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
