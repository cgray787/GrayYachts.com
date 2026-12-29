import { Mail, Phone, UserRound } from "lucide-react";
import { mailBroker } from "@/lib/portal/records";
import { listedContact, SERVICE_CONTACTS, type ServiceSpot } from "@/lib/portal/service-contacts";
import { cn } from "@/lib/utils";

/** card: a partner. profile: the lead person on a page. row: one of several, or inside another card. */
type Layout = "card" | "profile" | "row";

const FRAME: Record<Layout, string> = {
  card: "flex flex-col items-center rounded-xl border border-border bg-bg-card p-6 text-center",
  profile: "mb-8 flex flex-col items-center gap-6 rounded-xl border border-border bg-bg-card p-6 text-center md:flex-row md:items-start md:text-left",
  row: "flex items-start gap-4 rounded-xl border border-border bg-bg-card p-5",
};
const PHOTO: Record<Layout, string> = { card: "mb-4 h-20 w-20 text-lg", profile: "h-24 w-24 text-xl", row: "h-14 w-14 text-sm" };
const DETAILS: Record<Layout, string> = { card: "mt-4 flex-col items-center gap-1", profile: "mt-3 flex-wrap justify-center gap-x-4 md:justify-start", row: "mt-2 flex-wrap gap-x-4" };

/** One contact spot. Shows a real person or company only when listedContact() allows it. */
export function ServiceContactCard({
  spot,
  layout,
  subject,
  description,
  ask = "Ask Gray Yachts for a referral",
}: {
  spot: ServiceSpot;
  layout: Layout;
  /** Subject of the email to Gray Yachts. */
  subject: string;
  description?: string;
  ask?: string;
}) {
  const { role } = SERVICE_CONTACTS[spot];
  const listed = listedContact(SERVICE_CONTACTS[spot]);
  const detail = "inline-flex min-h-10 min-w-0 items-center gap-2 break-all text-sm text-text-secondary transition-colors hover:text-gold";
  const button =
    layout === "row"
      ? "mt-2 inline-flex min-h-10 items-center text-sm font-medium text-gold transition-colors hover:text-gold-hover"
      : cn("mt-5 inline-flex min-h-11 items-center justify-center rounded-lg bg-gold px-4 text-sm font-semibold text-bg-primary transition-colors hover:bg-gold-hover", layout === "card" && "w-full");

  return (
    <div className={FRAME[layout]}>
      {/* Photo placeholder */}
      <div className={cn("flex flex-shrink-0 items-center justify-center rounded-full bg-bg-secondary font-semibold text-text-secondary", PHOTO[layout])}>
        {listed ? listed.title.split(/\s+/).map((word) => word[0]).join("").slice(0, 2).toUpperCase() : <UserRound className="h-2/5 w-2/5" />}
      </div>
      <div className="w-full min-w-0 flex-1">
        <h3 className={cn("text-text-primary", layout === "row" ? "font-medium" : "text-lg font-semibold")}>{listed?.title ?? role}</h3>
        <p className="mt-0.5 text-sm font-medium text-gold">{listed ? role : "Details coming soon"}</p>
        {listed?.company && <p className="mt-0.5 text-xs text-text-secondary">{listed.company}</p>}
        {description && <p className="mt-2 text-sm leading-relaxed text-text-secondary">{description}</p>}
        {listed && (listed.phone || listed.email) ? (
          <div className={cn("flex", DETAILS[layout])}>
            {listed.phone && (
              <a href={`tel:${listed.phone.replace(/[^\d+]/g, "")}`} className={detail}>
                <Phone className="h-3.5 w-3.5 shrink-0" />
                {listed.phone}
              </a>
            )}
            {listed.email && (
              <a href={`mailto:${listed.email}`} className={detail}>
                <Mail className="h-3.5 w-3.5 shrink-0" />
                {listed.email}
              </a>
            )}
          </div>
        ) : (
          <a href={mailBroker(subject)} className={button}>
            {ask}
          </a>
        )}
      </div>
    </div>
  );
}
