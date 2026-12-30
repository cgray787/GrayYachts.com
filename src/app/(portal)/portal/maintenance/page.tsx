import { redirect } from "next/navigation";
import { spentThisYear } from "@/lib/portal/records";
import { loadMaintenance, loadVessels } from "@/lib/portal/records-data";
import { portalSession } from "@/lib/portal/server";
import MaintenanceClient from "./maintenance-client";

export const dynamic = "force-dynamic";

export default async function MaintenancePage() {
  const session = await portalSession();
  if (!session) redirect("/login");
  const vessels = await loadVessels(session);
  const records = vessels && (await loadMaintenance(session, vessels));
  return <MaintenanceClient records={records} spent={records && spentThisYear(records)} />;
}
