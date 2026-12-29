import Link from "next/link";
import { redirect } from "next/navigation";
import {
  BoatDetails,
  BoatSwitcher,
  BROKER_EMAIL,
  BrokerCard,
  card,
  goldButton,
  heading,
  PhotosCard,
  quietButton,
} from "@/components/portal/boat-cards";
import { splitEnvelopes, type PortalEnvelope } from "@/lib/graysign/server";
import { nextStep, type NextStep } from "@/lib/portal/home";
import { loadAgreements, loadBoat, loadFirstName } from "@/lib/portal/home-data";
import { portalSession } from "@/lib/portal/server";
import { shortDate } from "@/lib/portal/ui";

export const dynamic = "force-dynamic";

function NextStepCard({ step }: { step: NextStep }) {
  return (
    <section className={`${card} flex flex-wrap items-center justify-between gap-4 ${step.kind === "sign" ? "border-gold/40" : ""}`}>
      <div className="min-w-0">
        <h2 className={`${heading} text-xl`}>Next step</h2>
        <p className="mt-1 text-sm text-text-primary">
          {step.kind === "sign" && `${step.title} is ready to sign`}
          {step.kind === "details" && `Send us your boat's ${step.missing.join(", ")}`}
          {step.kind === "none" && "Nothing to do right now."}
          {step.kind === "unknown" && "Your next step can't be loaded right now. Please try again in a few minutes."}
        </p>
        {step.kind === "sign" && step.more > 0 && (
          <Link href="/portal/contracts" className="mt-1 inline-block text-sm text-gold hover:text-gold-hover">
            {step.more} more to sign
          </Link>
        )}
      </div>
      {step.kind === "sign" && (
        <form method="post" action={`/portal/contracts/${step.envelopeId}/sign`} target="_blank">
          <button type="submit" className={goldButton}>
            Review &amp; Sign
          </button>
        </form>
      )}
      {step.kind === "details" && (
        <a href={`mailto:${BROKER_EMAIL}?subject=${encodeURIComponent("My boat's details")}`} className={goldButton}>
          Email details
        </a>
      )}
    </section>
  );
}

function AgreementsCard({ envelopes }: { envelopes: PortalEnvelope[] | null }) {
  const { waiting, signed, completed } = splitEnvelopes(envelopes ?? []);
  const rows = [
    ...waiting.map((e) => ({ e, status: "Ready for you to sign" })),
    ...signed.map((e) => ({ e, status: "Signed by you. Waiting for the other signatures" })),
    ...completed.map((e) => ({ e, status: ["Completed", shortDate(e.completedAt)].filter(Boolean).join(" ") })),
  ];
  return (
    <section className={card}>
      <div className="flex items-center justify-between gap-4">
        <h2 className={`${heading} text-xl`}>Agreements</h2>
        <Link href="/portal/contracts" className="text-sm text-gold hover:text-gold-hover">
          View all
        </Link>
      </div>
      {envelopes === null ? (
        <p className="mt-3 text-sm text-text-secondary">Your agreements can&apos;t be loaded right now. Please try again in a few minutes.</p>
      ) : rows.length === 0 ? (
        <p className="mt-3 text-sm text-text-secondary">Nothing to sign right now.</p>
      ) : (
        <ul className="mt-2 divide-y divide-border">
          {rows.slice(0, 5).map(({ e, status }) => (
            <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="break-words text-sm text-text-primary">{e.title}</p>
                <p className="mt-0.5 text-xs text-text-secondary">{status}</p>
              </div>
              {e.status === "completed" && e.documents[0] && (
                <a href={`/portal/contracts/${e.id}/signed-pdf?doc=${e.documents[0].id}`} aria-label={`Download ${e.title}`} className={quietButton}>
                  Download
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default async function PortalHomePage({ searchParams }: { searchParams: Promise<{ vessel?: string | string[] }> }) {
  const session = await portalSession();
  if (!session) redirect("/login");
  const requested = (await searchParams).vessel;
  const [firstName, agreements, boat] = await Promise.all([
    loadFirstName(session),
    loadAgreements(),
    loadBoat(session, typeof requested === "string" ? requested : null),
  ]);
  const { vessels, vessel, photos } = boat;

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className={`${heading} text-3xl`}>Welcome{firstName ? `, ${firstName}` : ""}</h1>
      {vessels && vessel && <BoatSwitcher vessels={vessels} selected={vessel} path="/portal/dashboard" />}
      <div className="mt-6 space-y-5">
        <NextStepCard step={nextStep(agreements === "off" ? [] : agreements, vessels, vessel)} />
        {agreements !== "off" && <AgreementsCard envelopes={agreements} />}
        <div className="grid gap-5 md:grid-cols-2">
          <section className={card}>
            <div className="flex items-center justify-between gap-4">
              <h2 className={`${heading} text-xl`}>Your boat</h2>
              {vessel && (
                <Link href={`/portal/boat?vessel=${vessel.id}`} className="text-sm text-gold hover:text-gold-hover">
                  View
                </Link>
              )}
            </div>
            {vessel ? (
              <BoatDetails vessel={vessel} />
            ) : (
              <p className="mt-3 text-sm text-text-secondary">
                {vessels === null
                  ? "Your boat can't be loaded right now. Please try again in a few minutes."
                  : "No boat on file yet. Gray Yachts adds it here."}
              </p>
            )}
          </section>
          <BrokerCard />
        </div>
        {vessel && <PhotosCard photos={photos} limit={4} />}
      </div>
    </div>
  );
}
