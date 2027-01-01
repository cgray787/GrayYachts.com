"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import {
  Shield,
  Navigation,
  Anchor,
  Wrench,
  FileText,
  Upload,
  Download,
} from "lucide-react";
import { AgreementList } from "@/components/portal/agreement-list";
import { ListingPerformance } from "@/components/portal/listing-performance";
import { MARKETING_GLOW, MarketingTab } from "@/components/portal/marketing-tab";
import { YachtPhoto } from "@/components/portal/yacht-photo";
import type { ClientDocument } from "@/lib/portal/access";
import type { Listing } from "@/lib/portal/listing";
import type { MarketingView } from "@/lib/portal/marketing";
import { isPhoto, money, type AgreementLine, type MaintenanceRecord, type YachtCard } from "@/lib/portal/records";
import { fileKindLabel, fileSizeLabel, shortDate } from "@/lib/portal/ui";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/*  Services: nothing records a boat's own services yet, so each card   */
/*  says so and leads to the service page.                             */
/* ------------------------------------------------------------------ */

const SERVICE_CARDS = [
  { icon: Shield, iconColor: "text-success", iconBg: "bg-success/10", title: "Insurance", href: "/portal/services/insurance" },
  { icon: Navigation, iconColor: "text-info", iconBg: "bg-info/10", title: "Captain & Crew", href: "/portal/services/captain-crew" },
  { icon: Anchor, iconColor: "text-gold", iconBg: "bg-gold-muted", title: "Berth & Marina", href: "/portal/services/berth-marina" },
  { icon: Wrench, iconColor: "text-error", iconBg: "bg-error/10", title: "Engine Service", href: "/portal/services/engine-boat" },
] as const;

interface YachtDetailProps {
  yacht: YachtCard;
  missing: string[];
  location: string | null;
  /** Null values could not be loaded. */
  documents: ClientDocument[] | null;
  maintenance: MaintenanceRecord[] | null;
  agreements: AgreementLine[] | null | "off";
  /** "off" until Gray Yachts turns it on for this boat, or when it is not this person's to see. */
  listing: Listing | null | "off";
  /** "off" before the monthly tables exist, or when it is not this person's to see. */
  marketing: MarketingView | null | "off";
}

const TABS = ["Marketing", "Services", "Maintenance", "Documents", "Location"] as const;
type Tab = (typeof TABS)[number];

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export default function YachtDetailClient(props: YachtDetailProps) {
  const { yacht, missing } = props;
  const tabs = props.marketing === "off" && props.listing === "off" ? TABS.slice(1) : TABS;
  // Opens on Marketing once there are numbers to show, and on Services until then.
  const hasNumbers = props.marketing === "off" ? props.listing !== "off" : Boolean(props.marketing?.month);
  const [activeTab, setActiveTab] = useState<Tab>(hasNumbers ? "Marketing" : "Services");
  const tabBar = useRef<HTMLDivElement>(null);
  const openDocuments = () => {
    setActiveTab("Documents");
    tabBar.current?.scrollIntoView({ block: "start" });
  };

  return (
    <div className="min-h-screen bg-bg-primary">
      {/* ── Hero banner ── */}
      <div className="relative h-72 w-full overflow-hidden sm:h-80 md:h-96">
        <YachtPhoto url={yacht.photoUrl} gradient={yacht.gradient} className="absolute inset-0 h-full" />
        <div className="absolute inset-0 bg-gradient-to-b from-transparent to-bg-card" />
        {/* Yacht name */}
        <div className="absolute bottom-8 left-8 z-10 sm:bottom-10 sm:left-12">
          <h1 className="font-[family-name:var(--font-cormorant)] text-4xl font-light tracking-wide text-text-primary sm:text-5xl">
            {yacht.name}
          </h1>
          <p className="mt-1 text-sm text-text-secondary">
            {yacht.spec}
          </p>
          {missing.length > 0 && (
            <p className="mt-1 text-sm text-warning">Missing: {missing.join(", ")}</p>
          )}
        </div>
      </div>

      {/* ── Tab bar ── */}
      <div ref={tabBar} className="scroll-mt-16 border-b border-border">
        <div className="mx-auto max-w-7xl px-4 sm:px-10">
          <nav className="-mb-px flex justify-between gap-2 overflow-x-auto sm:justify-start sm:gap-8" aria-label="Yacht tabs">
            {tabs.map((tab) => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={cn(
                  "whitespace-nowrap border-b-2 py-4 text-[13px] font-medium sm:text-sm transition-colors",
                  activeTab === tab
                    ? "border-gold text-gold"
                    : "border-transparent text-text-secondary hover:text-text-primary"
                )}
              >
                {tab}
              </button>
            ))}
          </nav>
        </div>
      </div>

      {/* ── Tab content ── */}
      <div className={activeTab === "Marketing" ? MARKETING_GLOW : undefined}>
      <div className={cn("mx-auto max-w-7xl sm:px-10 sm:py-10", activeTab === "Marketing" ? "px-4 py-6" : "px-6 py-10")}>
        {activeTab === "Marketing" &&
          (props.marketing !== "off" ? (
            <MarketingTab marketing={props.marketing} onOpenDocuments={openDocuments} />
          ) : (
            // Until the monthly tables exist, a published listing keeps its earlier view.
            props.listing !== "off" && <ListingPerformance listing={props.listing} />
          ))}
        {activeTab === "Services" && <ServicesTab {...props} />}
        {activeTab === "Maintenance" && <MaintenanceSection records={props.maintenance} />}
        {activeTab === "Documents" && <DocumentsSection {...props} />}
        {activeTab === "Location" && <LocationTab location={props.location} />}
      </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Services tab                                                       */
/* ------------------------------------------------------------------ */

function ServicesTab(props: YachtDetailProps) {
  return (
    <div className="space-y-12">
      <AgreementsSection agreements={props.agreements} />

      {/* Service cards */}
      <section>
        <h2 className="font-[family-name:var(--font-cormorant)] text-2xl font-light text-text-primary mb-6">
          Active Services
        </h2>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {SERVICE_CARDS.map((card) => {
            const Icon = card.icon;
            return (
              <Link
                key={card.title}
                href={card.href}
                className="block rounded-lg border border-border bg-bg-card p-5 transition-colors hover:bg-bg-card-hover"
              >
                <div
                  className={cn(
                    "mb-4 inline-flex h-10 w-10 items-center justify-center rounded-lg",
                    card.iconBg
                  )}
                >
                  <Icon className={cn("h-5 w-5", card.iconColor)} />
                </div>
                <h3 className="text-sm font-semibold text-text-primary">
                  {card.title}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-text-secondary">
                  Nothing on file for this yacht yet.
                </p>
                <span
                  className={cn(
                    "mt-4 inline-block rounded-full px-2.5 py-0.5 text-xs font-medium",
                    "bg-bg-secondary text-text-secondary"
                  )}
                >
                  Not on file
                </span>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Maintenance records */}
      <MaintenanceSection records={props.maintenance} />

      {/* Documents */}
      <DocumentsSection {...props} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Agreements for this yacht                                          */
/* ------------------------------------------------------------------ */

function AgreementsSection({ agreements }: Pick<YachtDetailProps, "agreements">) {
  if (agreements === "off") return null;
  return (
    <section>
      <h2 className="mb-6 font-[family-name:var(--font-cormorant)] text-2xl font-light text-text-primary">
        Contracts
      </h2>
      {agreements?.length ? (
        <AgreementList lines={agreements} />
      ) : (
        <p className="rounded-lg border border-border bg-bg-card p-5 text-sm text-text-secondary">
          {agreements === null
            ? "This yacht's contracts can't be shown here right now. "
            : "You have no contracts to show for this yacht. "}
          <Link href="/portal/contracts" className="text-gold transition-colors hover:text-gold-hover">
            See all your contracts
          </Link>
        </p>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/*  Maintenance section (shared between Services & Maintenance tabs)   */
/* ------------------------------------------------------------------ */

/** Downloads the shown records as a CSV file. */
function exportRecords(records: MaintenanceRecord[]) {
  // A leading quote keeps a spreadsheet from running a cell as a formula.
  const cell = (value: string) => `"${value.replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
  const rows = [["Date", "Service", "Status", "Cost"], ...records.map((r) => [r.date, r.title, r.upcoming ? "Upcoming" : "Past", money(r.cost)])];
  const url = URL.createObjectURL(new Blob([rows.map((row) => row.map(cell).join(",")).join("\n")], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "maintenance-records.csv";
  link.click();
  URL.revokeObjectURL(url);
}

function MaintenanceSection({ records }: { records: MaintenanceRecord[] | null }) {
  return (
    <section>
      <div className="mb-5 flex items-center justify-between">
        <h2 className="font-[family-name:var(--font-cormorant)] text-2xl font-light text-text-primary">
          Maintenance Records
        </h2>
        <button
          type="button"
          disabled={!records?.length}
          onClick={() => exportRecords(records ?? [])}
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors enabled:hover:border-gold/50 enabled:hover:text-gold disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" />
          Export
        </button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-border bg-bg-secondary/50">
              <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider text-text-secondary">
                Date
              </th>
              <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider text-text-secondary">
                Service
              </th>
              <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider text-text-secondary">
                Status
              </th>
              <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider text-text-secondary text-right">
                Cost
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {!records?.length && (
              <tr>
                <td colSpan={4} className="px-5 py-8 text-center text-text-secondary">
                  {records === null
                    ? "Maintenance records can't be loaded right now."
                    : "No maintenance records under your login."}
                </td>
              </tr>
            )}
            {(records ?? []).map((row) => (
              <tr
                key={row.id}
                className="transition-colors hover:bg-bg-card-hover"
              >
                <td className="whitespace-nowrap px-5 py-3.5 text-text-secondary">
                  {row.date}
                </td>
                <td className="px-5 py-3.5 text-text-primary">
                  {row.title}
                </td>
                <td className="px-5 py-3.5">
                  <span
                    className={cn(
                      "inline-block rounded-full px-2.5 py-0.5 text-xs font-medium",
                      row.upcoming ? "bg-warning/10 text-warning" : "bg-success/10 text-success"
                    )}
                  >
                    {row.upcoming ? "Upcoming" : "Past"}
                  </span>
                </td>
                <td className="whitespace-nowrap px-5 py-3.5 text-right text-text-primary">
                  {money(row.cost)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/*  Documents section (shared between Services & Documents tabs)       */
/* ------------------------------------------------------------------ */

function DocumentsSection({ yacht, documents, agreements }: YachtDetailProps) {
  return (
    <section>
      <div className="mb-5 flex items-center justify-between">
        <h2 className="font-[family-name:var(--font-cormorant)] text-2xl font-light text-text-primary">
          Documents &amp; Records
        </h2>
        <Link
          href={`/portal/documents?vessel=${encodeURIComponent(yacht.id)}#send`}
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:border-gold/50 hover:text-gold"
        >
          <Upload className="h-3.5 w-3.5" />
          Send documents
        </Link>
      </div>

      {!documents?.length && (
        <p className="rounded-lg border border-border bg-bg-card p-5 text-sm text-text-secondary">
          {documents === null
            ? "This yacht's documents can't be loaded right now. Please try again in a few minutes."
            : "No documents on file yet."}
        </p>
      )}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {(documents ?? []).map((doc) => {
          return (
            <div
              key={doc.id}
              className="rounded-lg border border-border bg-bg-card p-5 transition-colors hover:bg-bg-card-hover"
            >
              <a href={doc.downloadUrl} download={doc.fileName} className="block">
                {isPhoto(doc) ? (
                  <YachtPhoto url={doc.downloadUrl} gradient={yacht.gradient} className="mb-4 h-28 rounded-lg" />
                ) : (
                  <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-lg bg-info/10">
                    <FileText className="h-5 w-5 text-info" />
                  </div>
                )}
                <h3 className="break-words text-sm font-semibold text-text-primary">
                  {doc.title}
                </h3>
                <p className="mt-1 text-xs text-text-secondary">
                  {[fileKindLabel(doc.fileType, doc.fileName), fileSizeLabel(doc.fileSize), shortDate(doc.createdAt)]
                    .filter(Boolean)
                    .join(" \u00b7 ")}
                </p>
              </a>
              {doc.source === "graysign" && agreements !== "off" && (
                <Link href="/portal/contracts" className="mt-2 inline-block text-xs text-gold transition-colors hover:text-gold-hover">
                  Signed contract
                </Link>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/*  Location tab (placeholder)                                         */
/* ------------------------------------------------------------------ */

function LocationTab({ location }: { location: string | null }) {
  return (
    <div className="flex flex-col items-center justify-center py-20">
      <div className="mb-4 inline-flex h-14 w-14 items-center justify-center rounded-full bg-gold-muted">
        <Navigation className="h-6 w-6 text-gold" />
      </div>
      <h3 className="font-[family-name:var(--font-cormorant)] text-xl font-light text-text-primary">
        {location ?? "No location on file yet"}
      </h3>
      <p className="mt-2 max-w-sm text-center text-sm text-text-secondary">
        {location ? "From this yacht\u2019s record. " : ""}Live tracking and voyage history are not
        available yet.
      </p>
    </div>
  );
}
