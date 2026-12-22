import type { Metadata } from "next";
import { isGraySignEnabled } from "@/lib/graysign/server";
import SellerDocumentsClient from "./seller-documents-client";

export const metadata: Metadata = {
  title: "Vessel Documents | Gray Yachts",
  robots: { index: false, follow: false },
};

// Phase 1 seller documents: vessel switcher, the four client-safe folders,
// and people with access. Data comes from the Phase 1 portal APIs, which
// scope every response to the signed-in user's vessels.
export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ vessel?: string | string[] }>;
}) {
  const sp = await searchParams;
  const requested = Array.isArray(sp.vessel) ? sp.vessel[0] : sp.vessel;
  return <SellerDocumentsClient initialVesselId={requested ?? null} contractsEnabled={isGraySignEnabled()} />;
}
