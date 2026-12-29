import Link from "next/link";
import type { ClientDocument, ClientVessel } from "@/lib/portal/access";
import { missingDetails } from "@/lib/portal/home";
import { statusLabel } from "@/lib/portal/ui";

export const heading = "font-[family-name:var(--font-cormorant)] font-semibold text-text-primary";
export const card = "rounded-xl border border-border bg-bg-card p-5";
export const goldButton =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-gold px-5 py-2.5 text-sm font-medium text-bg-primary transition-colors hover:bg-gold-hover";
export const quietButton =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:border-gold hover:text-gold";

const BROKER_PHONE = "425-671-8474";
export const BROKER_EMAIL = "connor@grayyachts.com";

export function BoatSwitcher({ vessels, selected, path }: { vessels: ClientVessel[]; selected: ClientVessel; path: string }) {
  if (vessels.length < 2) return null;
  return (
    <nav aria-label="Your boats" className="mt-4 flex flex-wrap gap-2">
      {vessels.map((v) => (
        <Link
          key={v.id}
          href={`${path}?vessel=${v.id}`}
          aria-current={v.id === selected.id ? "true" : undefined}
          className={`rounded-full border px-4 py-2 text-sm ${v.id === selected.id ? "border-gold text-gold" : "border-border text-text-secondary hover:text-text-primary"}`}
        >
          {v.name}
        </Link>
      ))}
    </nav>
  );
}

export function BoatDetails({ vessel }: { vessel: ClientVessel }) {
  const missing = missingDetails(vessel);
  const rows = [
    ["Year", vessel.year],
    ["Builder", vessel.manufacturer],
    ["Model", vessel.model],
    ["Length", vessel.lengthM ? `${Math.round(vessel.lengthM * 3.28084)} ft` : null],
    ["Location", vessel.location],
    ["Status", statusLabel(vessel.status)],
  ].filter(([, value]) => value);
  return (
    <>
      <p className="mt-1 text-sm text-text-primary">{vessel.name}</p>
      <dl className="mt-3 space-y-1.5 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex gap-2">
            <dt className="w-20 shrink-0 text-text-secondary">{label}</dt>
            <dd className="min-w-0 break-words text-text-primary">{value}</dd>
          </div>
        ))}
      </dl>
      {missing.length > 0 && <p className="mt-3 text-sm text-warning">Missing: {missing.join(", ")}</p>}
    </>
  );
}

export function PhotosCard({ photos, limit }: { photos: ClientDocument[] | null; limit?: number }) {
  const shown = limit ? (photos ?? []).slice(0, limit) : (photos ?? []);
  return (
    <section className={card}>
      <h2 className={`${heading} text-xl`}>Photos</h2>
      <p className="mt-1 text-sm text-text-secondary">Private. Only people with access to this boat and Gray Yachts can see these.</p>
      {photos === null ? (
        <p className="mt-4 text-sm text-text-secondary">Your photos can&apos;t be loaded right now. Please try again in a few minutes.</p>
      ) : photos.length === 0 ? (
        <p className="mt-4 text-sm text-text-secondary">No photos yet.</p>
      ) : (
        <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {shown.map((photo) => (
            <li key={photo.id}>
              {/* Served by the portal after its access check; the image optimizer would keep a copy outside it. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.downloadUrl} alt={photo.title} loading="lazy" className="aspect-[4/3] w-full rounded-lg bg-bg-secondary object-cover" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function BrokerCard() {
  return (
    <section className={card}>
      <h2 className={`${heading} text-xl`}>Your broker</h2>
      <p className="mt-1 text-sm text-text-secondary">Connor Gray, Gray Yachts</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <a href={`tel:+1${BROKER_PHONE.replace(/-/g, "")}`} aria-label={`Call ${BROKER_PHONE}`} className={quietButton}>
          Call
        </a>
        <a href={`mailto:${BROKER_EMAIL}`} className={quietButton}>
          Email
        </a>
      </div>
    </section>
  );
}
