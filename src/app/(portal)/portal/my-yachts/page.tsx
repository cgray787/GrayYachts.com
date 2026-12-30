import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { YachtPhoto } from "@/components/portal/yacht-photo";
import { yachtCard } from "@/lib/portal/records";
import { loadDocuments, loadVessels } from "@/lib/portal/records-data";
import { portalSession } from "@/lib/portal/server";

export const dynamic = "force-dynamic";

export default async function MyYachtsPage() {
  const session = await portalSession();
  if (!session) redirect("/login");
  const vessels = await loadVessels(session);
  const documents = await Promise.all((vessels ?? []).map((v) => loadDocuments(session, v.id)));
  const yachts = (vessels ?? []).map((v, i) => yachtCard(v, documents[i], i));

  return (
    <div className="mx-auto max-w-7xl">
      {/* Header */}
      <div className="mb-8">
        <h1 className="font-[family-name:var(--font-cormorant)] text-3xl font-semibold text-text-primary">
          My Yachts
        </h1>
        <p className="mt-1 text-sm text-text-secondary">
          Select a vessel to view details, services, and documents
        </p>
      </div>

      {yachts.length === 0 && (
        <div className="rounded-xl border border-dashed border-border bg-bg-card/50 px-6 py-12 text-center">
          <p className="text-sm text-text-primary">
            {vessels === null ? "Your yachts can't be loaded right now." : "No yachts on file yet."}
          </p>
          <p className="mt-1 text-xs text-text-secondary">
            {vessels === null
              ? "Please try again in a few minutes."
              : "Your yacht appears here once Gray Yachts links it to this login."}
          </p>
        </div>
      )}

      {/* Yacht Cards */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
        {yachts.map((yacht) => (
          <Link
            key={yacht.id}
            href={`/portal/my-yachts/${yacht.id}`}
            className="group overflow-hidden rounded-xl border border-border bg-bg-card transition-colors hover:border-border-light"
          >
            <YachtPhoto url={yacht.photoUrl} gradient={yacht.gradient} className="h-40" />
            <div className="p-5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-[family-name:var(--font-cormorant)] text-xl font-semibold text-text-primary">
                    {yacht.name}
                  </h2>
                  <p className="mt-1 text-sm text-text-secondary">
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
              <div className="mt-4 flex items-center gap-1 text-sm font-medium text-gold transition-colors group-hover:text-gold-hover">
                View Details
                <ChevronRight className="h-4 w-4" />
              </div>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
