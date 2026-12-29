import Link from "next/link";
import {
  Star,
  MapPin,
  Anchor,
  Zap,
  Droplets,
  Wifi,
  Shield,
  Car,
} from "lucide-react";
import { ServiceContactCard } from "@/components/portal/service-contact";
import { mailBroker } from "@/lib/portal/records";
import type { ServiceSpot } from "@/lib/portal/service-contacts";

const marinas: { name: string; spot: ServiceSpot; location: string; description: string; stats: { label: string; value: string }[]; gradient: string }[] = [
  {
    name: "Elliott Bay Marina",
    spot: "moorageElliottBay",
    location: "Puget Sound, Seattle WA",
    description:
      "Moorage on Elliott Bay. Ask Gray Yachts about slips, fees, and what the marina offers.",
    stats: [
      { label: "Total Slips", value: "Ask us" },
      { label: "Vessel Size", value: "Ask us" },
    ],
    gradient: "from-slate-700 via-blue-900 to-slate-800",
  },
  {
    name: "Leschi Marina",
    spot: "moorageLeschi",
    location: "Lake Washington, Seattle WA",
    description:
      "Moorage on Lake Washington. Ask Gray Yachts about slips, fees, and what the marina offers.",
    stats: [
      { label: "Total Slips", value: "Ask us" },
      { label: "Vessel Size", value: "Ask us" },
    ],
    gradient: "from-slate-800 via-teal-900 to-slate-700",
  },
];

const amenities = [
  { icon: Zap, label: "Shore Power" },
  { icon: Droplets, label: "Fresh Water" },
  { icon: Wifi, label: "Wi-Fi" },
  { icon: Shield, label: "Security" },
  { icon: Car, label: "Parking" },
];

export default function BerthMarinaPage() {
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
          <span className="text-gold">Berth & Marina</span>
        </div>
      </div>

      {/* Header */}
      <div className="mb-8">
        <h1 className="font-[family-name:var(--font-cormorant)] text-3xl font-semibold text-text-primary">
          Berth & Marina
        </h1>
        <p className="mt-2 text-sm text-text-secondary">
          Moorage in the Seattle area. Ask Gray
          Yachts about slips at the marinas below.
        </p>
      </div>

      {/* Banner */}
      <div className="mb-6 flex items-center gap-3 rounded-xl border border-gold/30 bg-gold/5 px-5 py-3">
        <Star className="h-4 w-4 text-gold" />
        <p className="text-sm font-medium text-gold">
          Looking for a slip? Tell us your yacht&apos;s size and dates
        </p>
      </div>

      {/* Marina Cards */}
      <div className="mb-8 grid grid-cols-1 gap-5 lg:grid-cols-2">
        {marinas.map((marina) => (
          <div
            key={marina.name}
            className="overflow-hidden rounded-xl border border-border bg-bg-card"
          >
            {/* Image Placeholder */}
            <div
              className={`h-44 bg-gradient-to-br ${marina.gradient}`}
            />

            <div className="p-6">
              <h3 className="text-lg font-semibold text-text-primary">
                {marina.name}
              </h3>
              <div className="mt-1 flex items-center gap-1.5 text-sm text-text-secondary">
                <MapPin className="h-3.5 w-3.5" />
                {marina.location}
              </div>
              <p className="mt-3 text-sm leading-relaxed text-text-secondary">
                {marina.description}
              </p>

              {/* Stats */}
              <div className="mt-4 flex items-center gap-6">
                {marina.stats.map((stat) => (
                  <div key={stat.label}>
                    <p className="text-lg font-semibold text-text-primary">
                      {stat.value}
                    </p>
                    <p className="text-xs text-text-secondary">{stat.label}</p>
                  </div>
                ))}
              </div>

              <div className="mt-5">
                <ServiceContactCard spot={marina.spot} layout="row" subject={`A slip at ${marina.name}`} ask="Ask Gray Yachts about a slip" />
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Amenities: neither marina's list is confirmed */}
      <div className="mb-8">
        <h2 className="mb-5 font-[family-name:var(--font-cormorant)] text-xl font-semibold text-text-primary">
          Amenities to Ask About
        </h2>
        <div className="flex flex-wrap gap-3">
          {amenities.map((amenity) => {
            const Icon = amenity.icon;
            return (
              <span
                key={amenity.label}
                className="flex items-center gap-2 rounded-full border border-border bg-bg-card px-4 py-2 text-sm font-medium text-text-primary"
              >
                <Icon className="h-4 w-4 text-gold" />
                {amenity.label}
              </span>
            );
          })}
        </div>
      </div>

      {/* CTA */}
      <div className="flex justify-center">
        <a href={mailBroker("A slip for my yacht")} className="flex items-center gap-2 rounded-lg bg-gold px-6 py-3 text-sm font-semibold text-bg-primary transition-colors hover:bg-gold-hover">
          <Anchor className="h-4 w-4" />
          Inquire About Slips
        </a>
      </div>
    </div>
  );
}
