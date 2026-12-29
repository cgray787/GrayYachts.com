import { mailBroker } from "@/lib/portal/records";

/** A designed section with nobody on file yet, and a working way to ask. */
export function NoneOnFile({ what, subject }: { what: string; subject: string }) {
  return (
    <div className="mb-8 rounded-xl border border-dashed border-border bg-bg-card/50 px-6 py-10 text-center">
      <p className="text-sm text-text-primary">No {what} on file yet.</p>
      <a href={mailBroker(subject)} className="mt-3 inline-flex min-h-10 items-center text-sm font-medium text-gold transition-colors hover:text-gold-hover">
        Ask Gray Yachts for a referral
      </a>
    </div>
  );
}
