import Link from "next/link";
import { Fragment } from "react";
import type { AgreementLine } from "@/lib/portal/records";

/** The boat's agreements, each with the one thing the client can do with it. */
export function AgreementList({ lines }: { lines: AgreementLine[] }) {
  const quiet =
    "inline-flex min-h-10 items-center rounded-md border border-border px-3 text-xs font-medium text-text-secondary transition-colors hover:border-gold/50 hover:text-gold";
  return (
    <ul className="space-y-3">
      {lines.map((line) => (
        <li key={line.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-bg-card p-5">
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold text-text-primary">{line.title}</p>
            <p className="mt-1 text-xs text-text-secondary">{line.label}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {line.state === "sign" && (
              <form method="post" action={`/portal/contracts/${line.id}/sign`} target="_blank">
                <button type="submit" className="min-h-10 rounded-lg bg-gold px-5 text-sm font-medium text-bg-primary transition-colors hover:bg-gold-hover">
                  Review &amp; Sign
                </button>
              </form>
            )}
            {line.documentIds.map((id) => (
              <Fragment key={id}>
                <a href={`/portal/contracts/${line.id}/signed-pdf?doc=${id}&view=1`} target="_blank" rel="noopener" className={quiet}>
                  View signed PDF
                </a>
                <a href={`/portal/contracts/${line.id}/signed-pdf?doc=${id}`} className={quiet}>
                  Download signed PDF
                </a>
              </Fragment>
            ))}
            <Link href="/portal/contracts" className={quiet}>
              Open Contracts
            </Link>
          </div>
        </li>
      ))}
    </ul>
  );
}
