import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BoatDetails, BoatSwitcher, BrokerCard, card, heading, PhotosCard, quietButton } from "@/components/portal/boat-cards";
import { loadBoat } from "@/lib/portal/home-data";
import { portalSession } from "@/lib/portal/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your Boat | Gray Yachts", robots: { index: false, follow: false } };

export default async function YourBoatPage({ searchParams }: { searchParams: Promise<{ vessel?: string | string[] }> }) {
  const session = await portalSession();
  if (!session) redirect("/login?redirect=%2Fportal%2Fboat");
  const requested = (await searchParams).vessel;
  const { vessels, vessel, photos } = await loadBoat(session, typeof requested === "string" ? requested : null);

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className={`${heading} text-3xl`}>Your Boat</h1>
      {!vessel ? (
        <p className={`${card} mt-6 text-sm text-text-secondary`}>
          {vessels === null
            ? "Your boat can't be loaded right now. Please try again in a few minutes."
            : "No boat on file yet. Gray Yachts adds it here."}
        </p>
      ) : (
        <>
          <BoatSwitcher vessels={vessels ?? []} selected={vessel} path="/portal/boat" />
          <div className="mt-6 space-y-5">
            <div className="grid gap-5 md:grid-cols-2">
              <section className={card}>
                <h2 className={`${heading} text-xl`}>Details</h2>
                <BoatDetails vessel={vessel} />
                <Link href={`/portal/documents?vessel=${vessel.id}`} className={`${quietButton} mt-5`}>
                  Open documents
                </Link>
              </section>
              <BrokerCard />
            </div>
            <PhotosCard photos={photos} />
          </div>
        </>
      )}
    </div>
  );
}
