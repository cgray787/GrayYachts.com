import Link from "next/link";
import {
  Ship,
  GraduationCap,
  Users,
  Phone,
} from "lucide-react";
import { ServiceContactCard } from "@/components/portal/service-contact";
import { mailBroker } from "@/lib/portal/records";

const services = [
  {
    icon: Ship,
    title: "Yacht Delivery",
    description:
      "Moving your vessel within the Pacific Northwest or beyond.",
  },
  {
    icon: GraduationCap,
    title: "Owner Training",
    description:
      "Time aboard your own vessel to practice docking, navigation, systems management, and emergency procedures.",
  },
  {
    icon: Users,
    title: "Charter Captain",
    description:
      "A captain for day cruises, corporate events, or extended voyages.",
  },
];

export default function CaptainCrewPage() {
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
          <span className="text-gold">Captain & Crew</span>
        </div>
      </div>

      {/* Header */}
      <div className="mb-8">
        <h1 className="font-[family-name:var(--font-cormorant)] text-3xl font-semibold text-text-primary">
          Captain & Crew Services
        </h1>
        <p className="mt-2 text-sm text-text-secondary">
          Ask Gray Yachts for a captain or crew referral for yacht delivery,
          training, or charters.
        </p>
      </div>

      {/* Captain Profile */}
      <ServiceContactCard spot="captain" layout="profile" subject="A captain for my yacht" />

      {/* Services to Ask About */}
      <div className="mb-8">
        <h2 className="mb-5 font-[family-name:var(--font-cormorant)] text-xl font-semibold text-text-primary">
          Services to Ask About
        </h2>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          {services.map((service) => {
            const Icon = service.icon;
            return (
              <div
                key={service.title}
                className="rounded-xl border border-border bg-bg-card p-6"
              >
                <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-lg bg-gold-muted">
                  <Icon className="h-5 w-5 text-gold" />
                </div>
                <h3 className="text-base font-semibold text-text-primary">
                  {service.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-text-secondary">
                  {service.description}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Crew */}
      <div className="mb-8">
        <h2 className="mb-5 font-[family-name:var(--font-cormorant)] text-xl font-semibold text-text-primary">
          Crew
        </h2>
        <ServiceContactCard spot="crew" layout="row" subject="Crew for my yacht" />
      </div>

      {/* Book CTA */}
      <div className="flex justify-center">
        <a href={mailBroker("A captain for my yacht")} className="flex items-center gap-2 rounded-lg bg-gold px-6 py-3 text-sm font-semibold text-bg-primary transition-colors hover:bg-gold-hover">
          <Phone className="h-4 w-4" />
          Ask About a Captain
        </a>
      </div>
    </div>
  );
}
