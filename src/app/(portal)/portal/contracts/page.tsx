import Link from "next/link";
import { Fragment } from "react";
import { notFound, redirect } from "next/navigation";
import {
  graySignSession,
  isGraySignEnabled,
  splitEnvelopes,
  type PortalEnvelope,
} from "@/lib/graysign/server";
import { loadAgreementBoats, loadVessels } from "@/lib/portal/records-data";
import { portalSession } from "@/lib/portal/server";
import { shortDate } from "@/lib/portal/ui";

export const dynamic = "force-dynamic";

const heading = "font-[family-name:var(--font-cormorant)] font-semibold text-text-primary";
const card = "rounded-xl border border-border bg-bg-card p-5";
const goldButton =
  "rounded-lg bg-gold px-5 py-2.5 text-sm font-medium text-bg-primary transition-colors hover:bg-gold-hover";
const quietButton =
  "rounded-lg border border-border px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:border-gold hover:text-gold";

/** From an agreement to its boat and that boat's documents, when the link is on record. */
function BoatLinks({ vesselId }: { vesselId: string | undefined }) {
  if (!vesselId) return null;
  const link = "text-xs text-gold transition-colors hover:text-gold-hover";
  return (
    <p className="mt-2 flex gap-4">
      <Link href={`/portal/my-yachts/${vesselId}`} className={link}>
        View yacht
      </Link>
      <Link href={`/portal/documents?vessel=${vesselId}`} className={link}>
        Documents
      </Link>
    </p>
  );
}

export default async function ContractsPage() {
  if (!isGraySignEnabled()) notFound();
  const session = await graySignSession();
  if (!session) redirect("/login");

  let envelopes: PortalEnvelope[] | null = null;
  try {
    envelopes = await session.api.listEnvelopes(session.client);
  } catch {
    // GraySign unreachable: say so below rather than failing the page.
  }
  const portal = await portalSession();
  const boats = portal && envelopes?.length ? await loadAgreementBoats(portal.db, (await loadVessels(portal)) ?? []) : {};
  const { waiting, signed, completed } = splitEnvelopes(envelopes ?? []);

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className={`${heading} text-3xl`}>Contracts</h1>
      <p className="mt-1 mb-8 text-sm text-text-secondary">Documents from Gray Yachts for your signature</p>

      {envelopes === null ? (
        <p className={`${card} text-sm text-text-secondary`}>
          Your contracts can&apos;t be loaded right now. Please try again in a few minutes.
        </p>
      ) : waiting.length + signed.length + completed.length === 0 ? (
        <p className={`${card} text-sm text-text-secondary`}>You have nothing to sign and no signed contracts right now.</p>
      ) : (
        <div className="space-y-10">
          {waiting.length > 0 && (
            <section>
              <h2 className={`${heading} mb-4 text-xl`}>Waiting for your signature</h2>
              <ul className="space-y-3">
                {waiting.map((e) => (
                  <li key={e.id} className={`${card} flex flex-wrap items-center justify-between gap-4`}>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-text-primary">{e.title}</p>
                      <p className="mt-1 text-xs text-text-secondary">
                        Sent by {e.senderName ?? "Gray Yachts"}
                        {e.sentAt ? ` · ${shortDate(e.sentAt)}` : ""}
                      </p>
                      <BoatLinks vesselId={boats?.[e.id]} />
                    </div>
                    <form method="post" action={`/portal/contracts/${e.id}/sign`} target="_blank">
                      <button type="submit" className={goldButton}>
                        Review &amp; Sign
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {signed.length > 0 && (
            <section>
              <h2 className={`${heading} mb-4 text-xl`}>Signed by you</h2>
              <ul className="space-y-3">
                {signed.map((e) => (
                  <li key={e.id} className={card}>
                    <p className="truncate text-sm font-medium text-text-primary">{e.title}</p>
                    <p className="mt-1 text-xs text-text-secondary">
                      Waiting for the other signatures. The signed copy will appear here when everyone has signed.
                    </p>
                    <BoatLinks vesselId={boats?.[e.id]} />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {completed.length > 0 && (
            <section>
              <h2 className={`${heading} mb-4 text-xl`}>Completed</h2>
              <ul className="space-y-3">
                {completed.map((e) => (
                  <li key={e.id} className={`${card} flex flex-wrap items-center justify-between gap-4`}>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-text-primary">{e.title}</p>
                      <p className="mt-1 text-xs text-text-secondary">
                        Completed{e.completedAt ? ` ${shortDate(e.completedAt)}` : ""}
                      </p>
                      <BoatLinks vesselId={boats?.[e.id]} />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {e.documents.map((d) => (
                        <Fragment key={d.id}>
                          <a
                            href={`/portal/contracts/${e.id}/signed-pdf?doc=${d.id}&view=1`}
                            target="_blank"
                            rel="noopener"
                            className={quietButton}
                            title={d.name}
                          >
                            View signed PDF
                          </a>
                          <a href={`/portal/contracts/${e.id}/signed-pdf?doc=${d.id}`} className={quietButton} title={d.name}>
                            Download signed PDF
                          </a>
                        </Fragment>
                      ))}
                      {e.certificateAvailable && (
                        <a href={`/portal/contracts/${e.id}/certificate`} className={quietButton}>
                          Certificate
                        </a>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
