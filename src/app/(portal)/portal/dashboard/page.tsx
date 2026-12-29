import { redirect } from "next/navigation";
import Link from "next/link";
import { nextAppointment, recentActivity, yachtCard } from "@/lib/portal/records";
import {
  agreementLines,
  loadActivity,
  loadAgreementBoats,
  loadAgreements,
  loadDocuments,
  loadFirstName,
  loadMaintenance,
  loadVessels,
} from "@/lib/portal/records-data";
import { portalSession } from "@/lib/portal/server";
import DashboardClient from "./dashboard-client";

export const dynamic = "force-dynamic";

const bar =
  "flex items-center justify-between gap-4 rounded-xl border bg-bg-card px-5 py-3 text-sm text-text-primary transition-colors hover:border-gold";

export default async function DashboardPage() {
  const session = await portalSession();
  if (!session) redirect("/login");

  const vesselsLoading = loadVessels(session);
  const [firstName, vessels, agreements, activityRows, documentsByVessel, maintenance, boats] = await Promise.all([
    loadFirstName(session),
    vesselsLoading,
    loadAgreements(),
    vesselsLoading.then((list) => (list ? loadActivity(session, list) : null)),
    vesselsLoading.then((list) => Promise.all((list ?? []).map((v) => loadDocuments(session, v.id)))),
    vesselsLoading.then((list) => (list ? loadMaintenance(session, list) : null)),
    vesselsLoading.then((list) => loadAgreementBoats(session.db, list ?? [])),
  ]);

  const documentsLoaded = vessels !== null && documentsByVessel.every((d) => d !== null);
  const documents = documentsByVessel.flatMap((d) => d ?? []);
  const envelopes = agreements === "off" ? [] : agreements;
  const lines = agreementLines(envelopes ?? []);
  const toSign = lines.filter((l) => l.state === "sign").length;
  const signed = lines.filter((l) => l.state === "signed");

  return (
    <>
      {(toSign > 0 || signed.length > 0 || envelopes === null) && (
        <div className="mx-auto mb-6 max-w-7xl space-y-3">
          {envelopes === null && (
            <p className="rounded-xl border border-border bg-bg-card px-5 py-3 text-sm text-text-secondary">
              Your contracts can&apos;t be loaded right now. Please try again in a few minutes.
            </p>
          )}
          {toSign > 0 && (
            <Link href="/portal/contracts" className={`${bar} border-gold/40`}>
              <span>
                You have {toSign} document{toSign === 1 ? "" : "s"} to sign
              </span>
              <span className="font-medium text-gold">Review</span>
            </Link>
          )}
          {signed.map((line) => (
            <Link key={line.id} href={boats?.[line.id] ? `/portal/my-yachts/${boats[line.id]}` : "/portal/contracts"} className={`${bar} border-border`}>
              <span className="min-w-0">
                {line.title}: signed by you. Waiting for the other signatures
              </span>
              <span className="shrink-0 font-medium text-gold">View</span>
            </Link>
          ))}
        </div>
      )}
      <DashboardClient
        firstName={firstName}
        yachts={vessels && vessels.map((v, i) => yachtCard(v, documentsByVessel[i], i))}
        activities={recentActivity(activityRows ?? [], documents, envelopes ?? [], vessels ?? [])}
        activityComplete={activityRows !== null && documentsLoaded && envelopes !== null}
        toSign={toSign}
        stats={{
          yachtCount: vessels && vessels.length,
          pendingServices: maintenance && maintenance.filter((r) => r.upcoming).length,
          documentCount: documentsLoaded ? documents.length : null,
          nextAppointment: maintenance && (nextAppointment(maintenance) ?? "None"),
        }}
      />
    </>
  );
}
