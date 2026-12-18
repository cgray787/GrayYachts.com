import { FleetPageClient } from "./fleet-page-client";
import { getLiveFleet } from "@/lib/fleet-live";

export const dynamic = "force-dynamic";

export default async function FleetPage() {
  const liveVessels = await getLiveFleet();
  return <FleetPageClient vessels={liveVessels} />;
}
