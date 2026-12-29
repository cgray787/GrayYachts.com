import { redirect } from "next/navigation";

// This page showed made-up sample records. It stays out of the portal until it
// reads real ones; old links and bookmarks go to a page that does.
export default function MaintenancePage() {
  redirect("/portal/dashboard");
}
