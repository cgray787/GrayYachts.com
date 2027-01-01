import { notFound, redirect } from "next/navigation";
import { vessels as vesselsForSale } from "@/lib/fleet";
import { canSeeAgreements } from "@/lib/portal/access";
import { marketingView } from "@/lib/portal/marketing";
import { missingDetails, yachtCard, type AgreementLine } from "@/lib/portal/records";
import { agreementLines, loadAgreementBoats, loadAgreements, loadDocuments, loadListing, loadMaintenance, loadMarketing, loadVessels } from "@/lib/portal/records-data";
import { portalSession } from "@/lib/portal/server";
import YachtDetailClient from "./yacht-detail-client";

export const dynamic = "force-dynamic";

export default async function YachtDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await portalSession();
  if (!session) redirect("/login");
  const { id } = await params;
  const vessels = await loadVessels(session);
  if (vessels === null) {
    return (
      <p className="mx-auto max-w-4xl rounded-xl border border-border bg-bg-card p-5 text-sm text-text-secondary">
        This yacht can&apos;t be loaded right now. Please try again in a few minutes.
      </p>
    );
  }
  // Only the client's own boats are in the list, so any other id is not found.
  const index = vessels.findIndex((v) => v.id === id);
  const vessel = vessels[index];
  if (!vessel) notFound();

  const [documents, maintenance, agreements, boats, listing, marketing] = await Promise.all([
    loadDocuments(session, vessel.id),
    loadMaintenance(session, vessels),
    loadAgreements(),
    loadAgreementBoats(session.db, [vessel]),
    loadListing(session.db, vessel),
    loadMarketing(session.db, vessel),
  ]);

  let lines: AgreementLine[] | null | "off" = null;
  if (agreements === "off" || !canSeeAgreements(vessel.role)) lines = "off";
  else if (agreements?.length === 0) lines = [];
  // Without the boat links it is not known which agreements are this boat's.
  else if (agreements && boats) lines = agreementLines(agreements.filter((e) => boats[e.id] === vessel.id));

  const listed = listing && listing !== "off" ? listing.status : null;
  const slug = listed?.listing_slug;
  const listingPhoto = (slug && vesselsForSale.find((v) => v.slug === slug)?.image) || null;

  return (
    <YachtDetailClient
      yacht={yachtCard(vessel, documents, index, listingPhoto)}
      missing={missingDetails(vessel)}
      location={vessel.location}
      documents={documents}
      maintenance={maintenance && maintenance.filter((r) => r.vesselId === vessel.id)}
      agreements={lines}
      listing={listing}
      marketing={marketing && marketing !== "off" ? marketingView(marketing, listed?.asking_price_usd) : marketing}
    />
  );
}
