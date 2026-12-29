import Link from "next/link";
import {
  Shield,
  Users,
  Anchor,
  Globe,
} from "lucide-react";
import { ServiceContactCard } from "@/components/portal/service-contact";

const coverageItems = [
  {
    icon: Shield,
    label: "Hull & Machinery",
  },
  {
    icon: Users,
    label: "P&I Liability",
  },
  {
    icon: Anchor,
    label: "Crew Coverage",
  },
  {
    icon: Globe,
    label: "Cruising Endorsements",
  },
];

export default function InsurancePage() {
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
          <span className="text-gold">Insurance & Financing</span>
        </div>
      </div>

      {/* Header */}
      <div className="mb-8 flex items-start justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-[family-name:var(--font-cormorant)] text-3xl font-semibold text-text-primary">
              Insurance & Financing
            </h1>
          </div>
          <p className="mt-2 text-sm text-text-secondary">
            Ask Gray Yachts for a referral for marine insurance, a survey, or boat financing
          </p>
        </div>
      </div>

      {/* Referrals Banner */}
      <div className="mb-6 rounded-xl border border-gold/30 bg-gold/5 px-5 py-3">
        <p className="text-sm font-medium text-gold">
          Referrals from Gray Yachts
        </p>
      </div>

      {/* Partner Cards */}
      <div className="mb-10 grid grid-cols-1 gap-5 lg:grid-cols-3">
        <ServiceContactCard spot="insurance" layout="card" subject="Insurance for my yacht" />
        <ServiceContactCard spot="surveyor" layout="card" subject="A survey for my yacht" />
        <ServiceContactCard spot="financing" layout="card" subject="Boat financing" />
      </div>

      {/* Coverage to Ask About */}
      <div>
        <h2 className="mb-5 font-[family-name:var(--font-cormorant)] text-xl font-semibold text-text-primary">
          Insurance Coverage to Ask About
        </h2>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {coverageItems.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.label}
                className="flex flex-col items-center gap-3 rounded-xl border border-border bg-bg-card p-5 text-center"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-gold-muted">
                  <Icon className="h-5 w-5 text-gold" />
                </div>
                <span className="text-sm font-medium text-text-primary">
                  {item.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
