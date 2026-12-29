// Loads the portal Home and Your Boat pages for the signed-in client. Server
// only. Each part loads on its own; `null` always means "could not load".
import { graySignSession, isGraySignEnabled, type PortalEnvelope } from "@/lib/graysign/server";
import type { ClientDocument, ClientVessel } from "./access";
import { vesselPhotos } from "./home";
import { listAccessibleVessels, listVesselDocuments, type PortalSession } from "./server";
import { pickVessel } from "./ui";

async function orNull<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch {
    return null; // Already logged by the data layer.
  }
}

export interface BoatData {
  vessels: ClientVessel[] | null;
  vessel: ClientVessel | null;
  photos: ClientDocument[] | null;
}

export async function loadBoat(session: PortalSession, requested: string | null): Promise<BoatData> {
  const vessels = await orNull(listAccessibleVessels(session.db, session.userId));
  // A boat the client cannot access is never in their list, so an id from the
  // address bar can only choose among their own.
  const vessel = pickVessel(vessels ?? [], requested);
  if (!vessel) return { vessels, vessel: null, photos: null };
  const documents = await orNull(listVesselDocuments(session.db, session.userId, vessel.id));
  return { vessels, vessel, photos: documents && documents !== "invalid_folder" ? vesselPhotos(documents.folders) : null };
}

/** The client's agreements; "off" when GrayYachts Sign is not connected. */
export async function loadAgreements(): Promise<PortalEnvelope[] | null | "off"> {
  if (!isGraySignEnabled()) return "off";
  return orNull(
    (async () => {
      const session = await graySignSession();
      if (!session) throw new Error("no confirmed session");
      return session.api.listEnvelopes(session.client);
    })(),
  );
}

export async function loadFirstName(session: PortalSession): Promise<string | null> {
  const result = await orNull<{ data: { full_name: string | null } | null }>(
    Promise.resolve(session.db.from("profiles").select("full_name").eq("id", session.userId).maybeSingle()),
  );
  return result?.data?.full_name?.trim().split(/\s+/)[0] || null;
}
