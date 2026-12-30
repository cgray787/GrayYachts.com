"use client";

import Link from "next/link";
import { useState } from "react";
import {
  Search,
  Bell,
  Ship,
  Wrench,
  FileText,
  Calendar,
} from "lucide-react";
import { YachtPhoto } from "@/components/portal/yacht-photo";
import type { Activity, YachtCard } from "@/lib/portal/records";

/* ───── Types ───── */

/** Null values could not be loaded. */
export interface DashboardStats {
  yachtCount: number | null;
  pendingServices: number | null;
  documentCount: number | null;
  nextAppointment: string | null;
}

interface DashboardClientProps {
  firstName: string | null;
  /** Null when the boats could not be loaded. */
  yachts: YachtCard[] | null;
  activities: Activity[];
  /** False when part of the activity could not be loaded. */
  activityComplete: boolean;
  toSign: number;
  stats: DashboardStats;
}

/* ───── Component ───── */

export default function DashboardClient({
  firstName,
  yachts,
  activities,
  activityComplete,
  toSign,
  stats: dashboardStats,
}: DashboardClientProps) {
  const [search, setSearch] = useState("");
  const matches = (...text: string[]) => text.join(" ").toLowerCase().includes(search.trim().toLowerCase());
  const shownYachts = (yachts ?? []).filter((y) => matches(y.name, y.spec));
  const shownActivities = activities.filter((a) => matches(a.title, a.detail));
  const stats = [
    {
      icon: Ship,
      value: dashboardStats.yachtCount,
      label: "Active Vessels",
      iconColor: "text-emerald-400",
      iconBg: "bg-emerald-400/10",
    },
    {
      icon: Wrench,
      value: dashboardStats.pendingServices,
      label: "Pending Services",
      iconColor: "text-gold",
      iconBg: "bg-gold-muted",
    },
    {
      icon: FileText,
      value: dashboardStats.documentCount,
      label: "Documents",
      iconColor: "text-blue-400",
      iconBg: "bg-blue-400/10",
    },
    {
      icon: Calendar,
      value: dashboardStats.nextAppointment,
      label: "Next Appointment",
      iconColor: "text-purple-400",
      iconBg: "bg-purple-400/10",
    },
  ];

  return (
    <div className="mx-auto max-w-7xl">
      {/* Header */}
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-[family-name:var(--font-cormorant)] text-3xl font-semibold text-text-primary">
            Welcome back{firstName ? `, ${firstName}` : ""}
          </h1>
          <p className="mt-1 text-sm text-text-secondary">
            Here&apos;s an overview of your fleet and services
          </p>
        </div>
        <div className="flex items-center gap-4">
          <div className="relative">
            <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-text-secondary" />
            <input
              type="search"
              aria-label="Search your fleet and activity"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search..."
              className="h-10 w-56 rounded-lg border border-border bg-bg-card pl-10 pr-4 text-sm text-text-primary placeholder:text-text-secondary focus:border-gold focus:outline-none"
            />
          </div>
          <Link
            href="/portal/contracts"
            aria-label={toSign === 1 ? "1 document to sign" : `${toSign} documents to sign`}
            className="relative flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-bg-card transition-colors hover:bg-bg-card-hover">
            <Bell className="h-[18px] w-[18px] text-text-secondary" />
            {toSign > 0 && (
              <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-gold text-[10px] font-bold text-bg-primary">
                {toSign}
              </span>
            )}
          </Link>
        </div>
      </div>

      {/* Stats Row */}
      <div className="mb-8 grid grid-cols-2 gap-5 lg:grid-cols-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="rounded-xl border border-border bg-bg-card p-5"
            >
              <div className="mb-3 flex items-center justify-between">
                <div
                  className={`flex h-10 w-10 items-center justify-center rounded-lg ${stat.iconBg}`}
                >
                  <Icon className={`h-5 w-5 ${stat.iconColor}`} />
                </div>
              </div>
              <p className={stat.value === null ? "py-1.5 text-sm text-text-secondary" : "text-2xl font-semibold text-text-primary"}>
                {stat.value ?? "Can't load right now"}
              </p>
              <p className="mt-0.5 text-sm text-text-secondary">{stat.label}</p>
            </div>
          );
        })}
      </div>

      {/* Fleet & Activity Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        {/* Your Fleet - 3/5 width */}
        <div className="lg:col-span-3">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-[family-name:var(--font-cormorant)] text-xl font-semibold text-text-primary">
              Your Fleet
            </h2>
            <Link
              href="/portal/my-yachts"
              className="text-sm text-gold transition-colors hover:text-gold-hover"
            >
              View All
            </Link>
          </div>
          <div className="space-y-4">
            {shownYachts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-bg-card/50 px-6 py-12 text-center">
                <p className="text-sm text-text-primary">
                  {yachts === null
                    ? "Your yachts can't be loaded right now."
                    : yachts.length > 0
                      ? "No yachts match your search."
                      : "No yachts on file yet."}
                </p>
                {!yachts?.length && (
                  <p className="mt-1 text-xs text-text-secondary">
                    {yachts === null
                      ? "Please try again in a few minutes."
                      : "Your yacht appears here once Gray Yachts links it to this login."}
                  </p>
                )}
              </div>
            ) : (
              shownYachts.map((yacht) => (
                <Link
                  key={yacht.id}
                  href={`/portal/my-yachts/${yacht.id}`}
                  className="block transition-colors hover:border-border-light overflow-hidden rounded-xl border border-border bg-bg-card"
                >
                  <YachtPhoto url={yacht.photoUrl} gradient={yacht.gradient} className="h-36" />
                  <div className="p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="font-medium text-text-primary">
                          {yacht.name}
                        </h3>
                        <p className="mt-0.5 text-sm text-text-secondary">
                          {yacht.spec}
                        </p>
                      </div>
                      {yacht.badge && (
                        <span
                          className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${yacht.badgeColor}`}
                        >
                          {yacht.badge}
                        </span>
                      )}
                    </div>
                  </div>
                </Link>
              ))
            )}
          </div>
        </div>

        {/* Recent Activity - 2/5 width */}
        <div className="lg:col-span-2">
          <h2 className="mb-4 font-[family-name:var(--font-cormorant)] text-xl font-semibold text-text-primary">
            Recent Activity
          </h2>
          <div className="rounded-xl border border-border bg-bg-card p-5">
            {!activityComplete && (
              <p className="mb-5 text-sm text-text-secondary">Some activity can&apos;t be loaded right now.</p>
            )}
            {activityComplete && shownActivities.length === 0 && (
              <p className="text-sm text-text-secondary">
                {activities.length > 0 ? "No activity matches your search." : "No activity yet."}
              </p>
            )}
            <ul className="space-y-5">
              {shownActivities.map((activity, i) => (
                <li key={i} className="flex items-start gap-3">
                  <span
                    className={`mt-1.5 block h-2.5 w-2.5 flex-shrink-0 rounded-full ${activity.dotColor}`}
                  />
                  <div>
                    <p className="text-sm font-medium text-text-primary">
                      {activity.href ? (
                        <Link href={activity.href} className="transition-colors hover:text-gold">
                          {activity.title}
                        </Link>
                      ) : (
                        activity.title
                      )}
                    </p>
                    <p className="mt-0.5 text-xs text-text-secondary">
                      {activity.detail}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
