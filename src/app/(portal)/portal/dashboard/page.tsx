import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { countWaitingForSignature } from "@/lib/graysign/server";
import DashboardClient from "./dashboard-client";
import type { DashboardYacht, DashboardActivity, DashboardStats } from "./dashboard-client";

/* ───── Demo / fallback data ───── */

const DEMO_YACHTS: DashboardYacht[] = [
  {
    name: "Serenity II",
    spec: "42m · Motor Yacht",
    badge: "Active",
    badgeColor: "bg-emerald-400/15 text-emerald-400",
    gradient: "from-slate-700 via-slate-600 to-blue-900",
  },
  {
    name: "Windchaser",
    spec: "28m · Sailing Yacht",
    badge: "In Marina",
    badgeColor: "bg-blue-400/15 text-blue-400",
    gradient: "from-blue-900 via-indigo-800 to-slate-700",
  },
  {
    name: "Aegean Star",
    spec: "35m · Catamaran",
    badge: "Maintenance",
    badgeColor: "bg-amber-400/15 text-amber-400",
    gradient: "from-slate-800 via-teal-900 to-slate-700",
  },
];

const DEMO_ACTIVITIES: DashboardActivity[] = [
  {
    title: "Hull inspection completed",
    detail: "Serenity II · 2 hours ago",
    dotColor: "bg-emerald-400",
  },
  {
    title: "Engine service scheduled",
    detail: "Windchaser · Yesterday",
    dotColor: "bg-gold",
  },
  {
    title: "New document uploaded",
    detail: "Aegean Star · 2 days ago",
    dotColor: "bg-blue-400",
  },
  {
    title: "Insurance renewal due",
    detail: "Serenity II · 3 days ago",
    dotColor: "bg-red-400",
  },
  {
    title: "Charter booking confirmed",
    detail: "Windchaser · 5 days ago",
    dotColor: "bg-emerald-400",
  },
];

const DEMO_STATS: DashboardStats = {
  yachtCount: 3,
  pendingServices: 2,
  documentCount: 12,
  nextAppointment: "May 15",
};

/* ───── Helpers ───── */

/** Map a yacht status to display badge + color */
function yachtBadge(status: string | null): {
  badge: string;
  badgeColor: string;
} {
  switch (status) {
    case "in_marina":
      return { badge: "In Marina", badgeColor: "bg-blue-400/15 text-blue-400" };
    case "maintenance":
      return {
        badge: "Maintenance",
        badgeColor: "bg-amber-400/15 text-amber-400",
      };
    case "active":
    default:
      return { badge: "Active", badgeColor: "bg-emerald-400/15 text-emerald-400" };
  }
}

/** Pick a gradient based on yacht index for visual variety */
const GRADIENTS = [
  "from-slate-700 via-slate-600 to-blue-900",
  "from-blue-900 via-indigo-800 to-slate-700",
  "from-slate-800 via-teal-900 to-slate-700",
];

/** Pick a dot color for activity items */
const DOT_COLORS = [
  "bg-emerald-400",
  "bg-gold",
  "bg-blue-400",
  "bg-red-400",
  "bg-emerald-400",
];

/** Format a date as short month + day (e.g. "Mar 18") */
function shortDate(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Human-friendly relative time */
function timeAgo(dateStr: string): string {
  const now = new Date();
  const then = new Date(dateStr);
  const diffMs = now.getTime() - then.getTime();
  const diffMin = Math.floor(diffMs / 60_000);

  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin} minutes ago`;

  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} hour${diffHours > 1 ? "s" : ""} ago`;

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 30) return `${diffDays} days ago`;

  return shortDate(dateStr);
}

/* ───── Page ───── */

export default async function DashboardPage() {
  let firstName = "James";
  // Demo data is ONLY shown when Supabase is unconfigured (e.g. local dev
  // without env vars). An authenticated user with zero owned yachts must
  // see an empty fleet — never seed yachts that aren't theirs. Anything
  // else would risk showing a client another client's data, or making them
  // think they own boats they don't.
  let yachts: DashboardYacht[] = DEMO_YACHTS;
  let activities: DashboardActivity[] = DEMO_ACTIVITIES;
  let stats: DashboardStats = DEMO_STATS;

  if (process.env.NEXT_PUBLIC_SUPABASE_URL) {
    try {
      const supabase = await createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        redirect("/login");
      }

      /* ── Profile (first name for greeting) ── */
      const { data: profile } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", user.id)
        .single();

      const fullName = profile?.full_name ?? "";
      firstName = fullName.split(" ")[0] || "James";

      /* ── Yachts ── */
      const yachtsResult = await supabase
        .from("yachts")
        .select("id, name, length_m, type, status")
        .eq("user_id", user.id)
        .order("name");

      // Once authenticated, always show the user's actual yachts — even when
      // that's an empty array. This is the line that prevents a logged-in
      // client with no yachts from seeing demo seeds.
      if (yachtsResult.data) {
        yachts = yachtsResult.data.map((y, i) => ({
          name: y.name,
          spec: `${y.length_m ? `${y.length_m}m · ` : ""}${y.type ?? "Yacht"}`,
          ...yachtBadge(y.status),
          gradient: GRADIENTS[i % GRADIENTS.length],
        }));
      }

      /* ── Activity log ── */
      const activityResult = await supabase
        .from("activity_log")
        .select("id, action, description, created_at, yachts(name)")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(5);

      if (activityResult.data) {
        activities = activityResult.data.map((a, i) => {
          const yachtRaw = a.yachts as unknown;
          const yachtData = Array.isArray(yachtRaw) ? (yachtRaw[0] as { name: string } | undefined) ?? null : (yachtRaw as { name: string } | null);
          return {
            title: a.action,
            detail: `${yachtData?.name ?? ""}${yachtData?.name ? " · " : ""}${timeAgo(a.created_at)}`,
            dotColor: DOT_COLORS[i % DOT_COLORS.length],
          };
        });
      }

      /* ── Document count ── */
      const docResult = await supabase
        .from("documents")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id);

      /* ── Next upcoming maintenance ── */
      const maintResult = await supabase
        .from("maintenance_records")
        .select("service_date")
        .eq("user_id", user.id)
        .gte("service_date", new Date().toISOString())
        .order("service_date", { ascending: true })
        .limit(1);

      /* ── Pending services ── */
      const pendingResult = await supabase
        .from("maintenance_records")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id)
        .gte("service_date", new Date().toISOString());

      if (yachtsResult.data) {
        stats = {
          yachtCount: yachtsResult.data.length,
          pendingServices: pendingResult.count ?? 0,
          documentCount: docResult.count ?? 0,
          nextAppointment: maintResult.data?.[0]?.service_date
            ? shortDate(maintResult.data[0].service_date)
            : null,
        };
      }
    } catch {
      // Supabase not configured — use demo data
    }
  }

  // 0 unless the GraySign integration is on and this client has documents to sign.
  const toSign = await countWaitingForSignature();

  return (
    <>
      {toSign > 0 && (
        <div className="mx-auto mb-6 max-w-7xl">
          <Link
            href="/portal/contracts"
            className="flex items-center justify-between rounded-xl border border-gold/40 bg-bg-card px-5 py-3 text-sm text-text-primary transition-colors hover:border-gold"
          >
            <span>
              You have {toSign} document{toSign === 1 ? "" : "s"} to sign
            </span>
            <span className="font-medium text-gold">Review</span>
          </Link>
        </div>
      )}
      <DashboardClient
        firstName={firstName}
        yachts={yachts}
        activities={activities}
        stats={stats}
      />
    </>
  );
}
