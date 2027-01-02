import Link from "next/link";
import { Wrench } from "lucide-react";
import { ServiceContactCard } from "@/components/portal/service-contact";
import { mailBroker } from "@/lib/portal/records";
import type { ServiceSpot } from "@/lib/portal/service-contacts";

const specialties: { spot: ServiceSpot; subject: string; description: string }[] = [
  {
    spot: "fiberglass",
    subject: "Fiberglass work for my yacht",
    description:
      "Gelcoat and fiberglass repair, structural reinforcement, blister repair, and custom fabrication.",
  },
  {
    spot: "painting",
    subject: "Painting for my yacht",
    description:
      "Hull painting, Awlgrip topside refinishing, anti-fouling bottom paint, and custom graphics.",
  },
  {
    spot: "hullCleaning",
    subject: "Hull cleaning for my yacht",
    description:
      "Underwater hull cleaning, zinc replacement, propeller service, and through-hull inspection.",
  },
  {
    spot: "detailing",
    subject: "Detailing for my yacht",
    description:
      "Interior and exterior detailing, teak restoration, stainless polishing, and ceramic coating.",
  },
  {
    spot: "canvas",
    subject: "Canvas for my yacht",
    description: "Canvas tops, covers, and enclosures: repair and replacement.",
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
          Ask Gray Yachts for a referral for your vessel&apos;s maintenance and
          repairs.
        </p>
      </div>

      {/* Engine Technician Profile */}
      <ServiceContactCard spot="engineTechnician" layout="profile" subject="Service for my yacht" />

      {/* Service Specialists */}
      <div className="mb-8">
        <h2 className="mb-5 font-[family-name:var(--font-cormorant)] text-xl font-semibold text-text-primary">
          Service Specialists
        </h2>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {specialties.map((specialty) => (
            <ServiceContactCard key={specialty.spot} layout="row" {...specialty} />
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
