"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronRight,
  Download,
  FileSignature,
  FileText,
  FolderOpen,
  Handshake,
  Image as ImageIcon,
  Lock,
  Ship,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";
import { UploadPanel } from "@/components/portal/upload-panel";
import { cn } from "@/lib/utils";
import type { ClientFolder, ClientVessel, FolderGroup } from "@/lib/portal/access";
import {
  countDocuments,
  countLabel,
  fileKindLabel,
  fileSizeLabel,
  peopleLabel,
  pickVessel,
  roleLabel,
  shortDate,
  statusLabel,
  vesselSpec,
} from "@/lib/portal/ui";

interface Person {
  name: string;
  role: string;
  isYou: boolean;
}

type LoadState = "loading" | "ready" | "error";

const glass =
  "rounded-2xl border border-gold/15 bg-[linear-gradient(180deg,rgba(255,255,255,0.045),rgba(255,255,255,0.015)),rgba(17,24,39,0.72)] shadow-[0_10px_40px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.05)] backdrop-blur-xl";
const serif = "font-[family-name:var(--font-cormorant)]";

const FOLDER_ICONS: Record<ClientFolder, typeof FileText> = {
  listing_agreement: FileText,
  marketing_assets: ImageIcon,
  survey_mechanical: Wrench,
  offers_closing: Handshake,
};

const PREVIEW_COUNT = 3;

function initials(name: string): string {
  return (
    name
      .split(" ")
      .filter(Boolean)
      .map((p) => p[0])
      .join("")
      .toUpperCase()
      .slice(0, 2) || "GY"
  );
}

function VesselImage({ vessel, className }: { vessel: ClientVessel; className?: string }) {
  if (vessel.imageUrl) {
    // Vessel photos are remote listing images; a plain img avoids host config drift.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={vessel.imageUrl} alt="" className={cn("object-cover", className)} />;
  }
  return (
    <div
      className={cn(
        "flex items-center justify-center bg-[linear-gradient(135deg,#0c1220,#1a2332_55%,#0a1628)]",
        className,
      )}
    >
      <Ship className="h-8 w-8 text-gold/60" strokeWidth={1.25} />
    </div>
  );
}

export default function SellerDocumentsClient({
  initialVesselId,
  contractsEnabled = false,
}: {
  initialVesselId: string | null;
  /** Mirrors the sidebar: the Contracts card is hidden when GrayYachts Sign is off (that page 404s). */
  contractsEnabled?: boolean;
}) {
  const router = useRouter();
  const [vesselsState, setVesselsState] = useState<LoadState>("loading");
  const [vessels, setVessels] = useState<ClientVessel[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialVesselId);

  const [docsState, setDocsState] = useState<LoadState>("loading");
  const [folders, setFolders] = useState<FolderGroup[]>([]);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  /** Goes up when a client sends files, so the list is read again in place. */
  const [sentCount, setSentCount] = useState(0);

  const loadVessels = useCallback(async () => {
    setVesselsState("loading");
    try {
      const res = await fetch("/api/portal/vessels", { cache: "no-store" });
      if (res.status === 401) {
        router.replace("/login?redirect=%2Fportal%2Fdocuments");
        return;
      }
      if (!res.ok) throw new Error("vessels");
      const body = (await res.json()) as { vessels: ClientVessel[] };
      setVessels(body.vessels ?? []);
      setVesselsState("ready");
    } catch {
      setVesselsState("error");
    }
  }, [router]);

  useEffect(() => {
    void loadVessels();
  }, [loadVessels]);

  const selected = useMemo(() => pickVessel(vessels, selectedId), [vessels, selectedId]);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    if (!sentCount) setDocsState("loading");
    setPeople(null);
    setExpanded({});
    (async () => {
      try {
        const res = await fetch("/api/portal/vessels/" + encodeURIComponent(selected.id) + "/documents", {
          cache: "no-store",
        });
        if (!res.ok) throw new Error("documents");
        const body = (await res.json()) as { folders: FolderGroup[] };
        if (!cancelled) {
          setFolders(body.folders ?? []);
          setDocsState("ready");
        }
      } catch {
        if (!cancelled) setDocsState("error");
      }
    })();
    (async () => {
      try {
        const res = await fetch("/api/portal/vessels/" + encodeURIComponent(selected.id) + "/members", {
          cache: "no-store",
        });
        if (!res.ok) return;
        const body = (await res.json()) as { people: Person[] };
        if (!cancelled) setPeople(body.people ?? []);
      } catch {
        // People panel is optional; hide it if unavailable.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected, sentCount]);

  function chooseVessel(id: string) {
    setSentCount(0);
    setFolders([]);
    setDocsState("loading");
    setSelectedId(id);
    const url = new URL(window.location.href);
    url.searchParams.set("vessel", id);
    window.history.replaceState(null, "", url.toString());
  }

  if (vesselsState === "loading") {
    return (
      <div className="mx-auto max-w-7xl" aria-busy="true">
        <div className="h-10 w-64 animate-pulse rounded-lg bg-bg-card" />
        <div className="mt-6 h-56 animate-pulse rounded-2xl bg-bg-card" />
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-44 animate-pulse rounded-2xl bg-bg-card" />
          ))}
        </div>
      </div>
    );
  }

  if (vesselsState === "error") {
    return (
      <div className="mx-auto max-w-3xl">
        <h1 className={cn(serif, "text-3xl font-semibold text-text-primary")}>Vessel Documents</h1>
        <div className={cn(glass, "mt-6 p-6")}>
          <p className="text-sm text-text-secondary">
            Your documents can&apos;t be loaded right now. Please try again in a few minutes.
          </p>
          <button
            type="button"
            onClick={() => void loadVessels()}
            className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm font-medium text-text-primary transition-colors hover:border-gold hover:text-gold"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!selected) {
    return (
      <div className="mx-auto max-w-3xl">
        <h1 className={cn(serif, "text-3xl font-semibold text-text-primary sm:text-4xl")}>Vessel Documents</h1>
        <div className={cn(glass, "mt-6 flex flex-col items-center p-10 text-center")}>
          <Ship className="h-10 w-10 text-gold/70" strokeWidth={1.25} />
          <p className={cn(serif, "mt-4 text-2xl text-text-primary")}>No vessels linked yet</p>
          <p className="mt-2 max-w-md text-sm text-text-secondary">
            When your Gray Yachts advisor links your vessel to this login, it and its documents will appear here.
          </p>
        </div>
      </div>
    );
  }

  const status = statusLabel(selected.status);
  const docCount = docsState === "ready" ? countDocuments(folders) : null;

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-6">
        <h1 className={cn(serif, "text-3xl font-semibold text-text-primary sm:text-4xl")}>Vessel Documents</h1>
        <p className="mt-1 text-sm text-text-secondary">Your seller portal for the vessels you have access to.</p>
      </div>

      {/* Vessel hero + switcher */}
      <section className={cn("mb-6 grid gap-4", vessels.length > 1 && "lg:grid-cols-[1.6fr_1fr] lg:gap-5")}>
        <div className={cn(glass, "relative min-h-[230px] overflow-hidden sm:min-h-[250px]")}>
          <VesselImage vessel={selected} className="absolute inset-0 h-full w-full" />
          <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(6,10,18,0.92),rgba(6,10,18,0.7)_45%,rgba(6,10,18,0.25))] max-sm:bg-[linear-gradient(0deg,rgba(6,10,18,0.95)_10%,rgba(6,10,18,0.55)_60%,rgba(6,10,18,0.25))]" />
          <div className="relative flex h-full min-h-[230px] flex-col justify-end p-5 sm:min-h-[250px] sm:p-7">
            <p className="mb-2 text-[11px] uppercase tracking-[0.2em] text-gold">
              Selected vessel{status ? " · " + status : ""}
            </p>
            <h2 className={cn(serif, "text-3xl font-medium leading-none text-text-primary sm:text-[40px]")}>
              {selected.name}
            </h2>
            {vesselSpec(selected) && <p className="mt-2 text-sm text-slate-300">{vesselSpec(selected)}</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-gold/35 bg-gold/10 px-3 py-1.5 text-xs font-medium text-gold-hover">
                <Users className="h-3.5 w-3.5" />
                Your access: {roleLabel(selected.role)}
              </span>
              {people && people.length > 0 && (
                <span className="inline-flex items-center rounded-full border border-border-light bg-white/5 px-3 py-1.5 text-xs text-slate-300">
                  {peopleLabel(people.length)}
                </span>
              )}
              <Link
                href={"/portal/my-yachts/" + selected.id}
                className="inline-flex items-center gap-1 rounded-full border border-border-light bg-white/5 px-3 py-1.5 text-xs text-slate-300 transition-colors hover:border-gold hover:text-gold"
              >
                View yacht
                <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        </div>

        {vessels.length > 1 && (
          <div className="flex flex-col gap-3">
            <p className="px-1 text-[11px] uppercase tracking-[0.18em] text-text-secondary">Switch vessel</p>
            {vessels.map((v) => {
              const active = v.id === selected.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => chooseVessel(v.id)}
                  aria-pressed={active}
                  className={cn(
                    glass,
                    "flex min-h-[72px] w-full items-center gap-3.5 p-3.5 text-left transition-colors hover:border-gold/40",
                    active && "border-gold/45",
                  )}
                >
                  <VesselImage vessel={v} className="h-16 w-[84px] shrink-0 rounded-xl sm:w-24" />
                  <span className="min-w-0">
                    <span className="block truncate text-[15px] font-medium text-text-primary">{v.name}</span>
                    <span className="mt-0.5 block truncate text-xs text-text-secondary">{vesselSpec(v)}</span>
                    <span className="mt-2 inline-flex rounded-full border border-gold/35 bg-gold/10 px-2 py-0.5 text-[11px] text-gold-hover">
                      {roleLabel(v.role)}
                    </span>
                  </span>
                  <ChevronRight className={cn("ml-auto h-[18px] w-[18px] shrink-0", active ? "text-gold" : "text-text-secondary")} />
                </button>
              );
            })}
            <p className="flex items-center gap-2 px-1 text-xs text-text-secondary">
              <Lock className="h-3.5 w-3.5 shrink-0 text-gold" />
              You only see vessels you are linked to.
            </p>
          </div>
        )}
      </section>

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className={cn(serif, "text-2xl font-medium text-text-primary sm:text-3xl")}>Documents</h2>
          <p className="mt-0.5 text-[13px] text-text-secondary">
            {selected.name}
            {docCount !== null ? " · " + countLabel(docCount) : ""}
          </p>
        </div>
        <span className="inline-flex w-fit items-center gap-2 rounded-full border border-border bg-bg-card px-3 py-1.5 text-xs text-slate-300">
          <ShieldCheck className="h-3.5 w-3.5 text-gold" />
          Only documents shared with you appear here
        </span>
      </div>

      <UploadPanel key={selected.id} vesselId={selected.id} role={selected.role} onSent={() => setSentCount((n) => n + 1)} />

      <section className="grid gap-4 lg:grid-cols-[2fr_1fr] lg:gap-5">
        <div>
          {docsState === "loading" && (
            <div className="grid gap-4 md:grid-cols-2" aria-busy="true">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-44 animate-pulse rounded-2xl bg-bg-card" />
              ))}
            </div>
          )}
          {docsState === "error" && (
            <div className={cn(glass, "p-6 text-sm text-text-secondary")}>
              Documents for this vessel can&apos;t be loaded right now. Please try again in a few minutes.
            </div>
          )}
          {docsState === "ready" && (
            <div className="grid gap-3 md:grid-cols-2 md:gap-4">
              {folders.map((folder) => {
                const Icon = FOLDER_ICONS[folder.folder] ?? FolderOpen;
                const showAll = expanded[folder.folder] === true;
                const visible = showAll ? folder.documents : folder.documents.slice(0, PREVIEW_COUNT);
                return (
                  <div key={folder.folder} className={cn(glass, "p-4 sm:p-5")} data-folder={folder.folder}>
                    <div className="mb-3 flex items-center gap-3.5">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[13px] border border-gold/30 bg-[linear-gradient(180deg,rgba(201,169,110,0.22),rgba(201,169,110,0.08))] text-gold">
                        <Icon className="h-[22px] w-[22px]" strokeWidth={1.6} />
                      </div>
                      <div className="min-w-0">
                        <h3 className={cn(serif, "text-[21px] font-semibold text-text-primary")}>{folder.label}</h3>
                        <p className="text-xs text-text-secondary">{countLabel(folder.count)}</p>
                      </div>
                    </div>
                    {folder.documents.length === 0 ? (
                      <p className="border-t border-border/80 py-3 text-[13px] text-text-secondary">
                        No documents in this folder yet.
                      </p>
                    ) : (
                      <ul>
                        {visible.map((doc) => {
                          const meta = [
                            fileKindLabel(doc.fileType, doc.fileName),
                            fileSizeLabel(doc.fileSize),
                            shortDate(doc.createdAt),
                          ]
                            .filter(Boolean)
                            .join(" · ");
                          return (
                            <li key={doc.id} className="flex min-h-[52px] items-center gap-3 border-t border-border/80 py-2">
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/5 text-text-secondary">
                                <FileText className="h-4 w-4" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[13px] text-text-primary">{doc.title}</p>
                                <p className="mt-0.5 truncate text-[11px] text-text-secondary">
                                  {meta}
                                  {doc.source === "graysign" && " · "}
                                  {doc.source === "graysign" &&
                                    (contractsEnabled ? (
                                      <Link href="/portal/contracts" className="text-gold hover:text-gold-hover">
                                        GrayYachts Sign
                                      </Link>
                                    ) : (
                                      "GrayYachts Sign"
                                    ))}
                                </p>
                              </div>
                              <a
                                href={doc.downloadUrl}
                                download={doc.fileName}
                                aria-label={"Download " + doc.title}
                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-gold transition-colors hover:bg-gold/10"
                              >
                                <Download className="h-[17px] w-[17px]" />
                              </a>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {folder.documents.length > PREVIEW_COUNT && (
                      <button
                        type="button"
                        onClick={() => setExpanded((e) => ({ ...e, [folder.folder]: !showAll }))}
                        className="mt-1 min-h-10 w-full border-t border-border/80 pt-2 text-left text-xs text-gold hover:text-gold-hover"
                      >
                        {showAll ? "Show fewer" : "View all " + folder.documents.length}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-4">
          {contractsEnabled && (
          <div className={cn(glass, "relative overflow-hidden p-5")}>
            <div className="pointer-events-none absolute -right-14 -top-14 h-48 w-48 rounded-full bg-[radial-gradient(circle,rgba(201,169,110,0.22),transparent_70%)]" />
            <p className="relative flex items-center gap-2 text-xs uppercase tracking-[0.14em] text-gold">
              <FileSignature className="h-4 w-4" />
              GrayYachts Sign
            </p>
            <h3 className={cn(serif, "relative mt-2 text-[26px] font-semibold text-text-primary")}>Contracts</h3>
            <p className="relative text-[13px] text-text-secondary">
              Review, sign, and download your completed agreements.
            </p>
            <Link
              href="/portal/contracts"
              className="relative mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-gold px-4 text-sm font-semibold text-bg-primary transition-colors hover:bg-gold-hover"
            >
              Open Contracts
            </Link>
          </div>
          )}

          {people && people.length > 0 && (
            <div className={cn(glass, "p-5")}>
              <h3 className={cn(serif, "text-[22px] font-semibold text-text-primary")}>People with access</h3>
              <p className="mb-2 text-xs text-text-secondary">{selected.name} · each person signs in separately</p>
              <ul>
                {people.map((p, i) => (
                  <li key={i} className="flex items-center gap-3 border-t border-border/80 py-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-gold/35 bg-bg-secondary text-[11px] font-semibold text-gold">
                      {initials(p.name)}
                    </div>
                    <p className="min-w-0 flex-1 truncate text-[13px] text-text-primary">
                      {p.name}
                      {p.isYou ? " (you)" : ""}
                    </p>
                    <span className="shrink-0 rounded-full border border-gold/30 px-2.5 py-1 text-[11px] text-gold-hover">
                      {roleLabel(p.role)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className={cn(glass, "flex items-start gap-3 p-4 text-xs leading-relaxed text-text-secondary")}>
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-gold" />
            <p>Broker notes, internal comps, and admin files are never shown in the seller portal.</p>
          </div>
        </div>
      </section>
    </div>
  );
}
