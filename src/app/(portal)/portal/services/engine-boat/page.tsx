import Link from "next/link";
import { Wrench } from "lucide-react";
import { NoneOnFile } from "@/components/portal/none-on-file";
import { mailBroker } from "@/lib/portal/records";

const specialties = [
  {
    role: "Fiberglass",
    description:
      "Expert gelcoat and fiberglass repair, structural reinforcement, blister repair, and custom fabrication.",
  },
  {
    role: "Painting",
    description:
      "Professional hull painting, Awlgrip topside refinishing, anti-fouling bottom paint, and custom graphics.",
  },
  {
    role: "Hull Cleaning",
    description:
      "Underwater hull cleaning, zinc replacement, propeller service, and through-hull inspection. Eco-friendly methods.",
  },
  {
    role: "Detail Cleaning",
    description:
      "Premium interior and exterior detailing, teak restoration, canvas care, stainless polishing, and ceramic coating.",
  },
];

export default function EngineBoatPage() {
  return (
    <div className="mx-auto max-w-7xl">
      {/* Breadcrumb */}
      <div className="mb-6">
        <div className="flex items-center gap-2 text-sm">
          <Link
            href="/portal/services"
            className="text-gold transition-colors hover:text-gold-hover"
          >
            Services
          </Link>
          <span className="text-text-secondary">/</span>
          <span className="text-gold">Engine & Boat Service</span>
        </div>
      </div>

      {/* Header */}
      <div className="mb-8">
        <h1 className="font-[family-name:var(--font-cormorant)] text-3xl font-semibold text-text-primary">
          Engine & Boat Service
        </h1>
        <p className="mt-2 text-sm text-text-secondary">
          Expert marine technicians and specialists available for all your vessel
          maintenance and repair needs. Mobile service available throughout the
          Puget Sound region.
        </p>
      </div>

      {/* The lead technician profile returns here once one is confirmed */}
      <NoneOnFile what="lead technician" subject="Service for my yacht" />

      {/* Service Specialists */}
      <div className="mb-8">
        <h2 className="mb-5 font-[family-name:var(--font-cormorant)] text-xl font-semibold text-text-primary">
          Service Specialists
        </h2>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {specialties.map((specialty) => (
            <div
              key={specialty.role}
              className="flex items-start gap-4 rounded-xl border border-border bg-bg-card p-5"
            >
              <div className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-full bg-bg-secondary text-sm font-semibold text-text-secondary">
                <Wrench className="h-5 w-5" />
              </div>
              <div className="flex-1">
                <h3 className="font-medium text-text-primary">
                  {specialty.role}
                </h3>
                <p className="mt-0.5 text-sm font-medium text-gold">
                  No specialist on file yet
                </p>
                <p className="mt-2 text-sm leading-relaxed text-text-secondary">
                  {specialty.description}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* CTA */}
      <div className="flex justify-center">
        <a href={mailBroker("Service for my yacht")} className="flex items-center gap-2 rounded-lg bg-gold px-6 py-3 text-sm font-semibold text-bg-primary transition-colors hover:bg-gold-hover">
          <Wrench className="h-4 w-4" />
          Ask About Service
        </a>
      </div>
    </div>
  );
}
