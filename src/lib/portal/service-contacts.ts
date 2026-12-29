// Who a client can contact on the portal's Services pages.
//
// THIS REPOSITORY IS PUBLIC. Anyone can read this file, whatever `confirmed`
// says. Add a person or company here only after they have agreed to be listed,
// and never keep details here while an arrangement is still being discussed.
//
// To list someone: fill in the fields for their role and set confirmed to true.
// Until then the page shows the role, "Details coming soon" and a button that
// emails Gray Yachts.

export interface ServiceContact {
  role: string;
  name?: string;
  company?: string;
  phone?: string;
  email?: string;
  /** true only once they have agreed to be listed. */
  confirmed: boolean;
}

export type ServiceSpot =
  | "moorageElliottBay"
  | "moorageLeschi"
  | "insurance"
  | "surveyor"
  | "financing"
  | "captain"
  | "crew"
  | "engineTechnician"
  | "fiberglass"
  | "painting"
  | "hullCleaning"
  | "detailing"
  | "canvas";

export const SERVICE_CONTACTS: Record<ServiceSpot, ServiceContact> = {
  moorageElliottBay: { role: "Moorage Contact, Elliott Bay Marina", confirmed: false },
  moorageLeschi: { role: "Moorage Contact, Leschi", confirmed: false },
  insurance: { role: "Marine Insurance", confirmed: false },
  surveyor: { role: "Marine Surveyor", confirmed: false },
  financing: { role: "Boat Financing", confirmed: false },
  captain: { role: "Captain", confirmed: false },
  crew: { role: "Crew", confirmed: false },
  engineTechnician: { role: "Engine Technician", confirmed: false },
  fiberglass: { role: "Fiberglass", confirmed: false },
  painting: { role: "Painting", confirmed: false },
  hullCleaning: { role: "Hull Cleaning", confirmed: false },
  detailing: { role: "Detailing", confirmed: false },
  canvas: { role: "Canvas", confirmed: false },
};

export interface ListedContact {
  /** The person, or the company when no person is named. */
  title: string;
  company: string | null;
  phone: string | null;
  email: string | null;
}

/** The only way a page reads a contact. Null unless they are confirmed and named. */
export function listedContact(contact: ServiceContact): ListedContact | null {
  if (contact.confirmed !== true) return null;
  const name = contact.name?.trim();
  const company = contact.company?.trim();
  const title = name || company;
  if (!title) return null;
  return { title, company: (name && company) || null, phone: contact.phone?.trim() || null, email: contact.email?.trim() || null };
}
