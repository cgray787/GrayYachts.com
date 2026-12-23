import type { Metadata } from "next";
import { STRIP_LINK_SECRETS_SCRIPT } from "@/lib/portal/password-screens";

// Password flow pages: never send the address to another site, never cache,
// never index. The inline script removes any link secret from the address
// before other scripts run.
export const passwordPageMetadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export function StripLinkSecrets() {
  return <script dangerouslySetInnerHTML={{ __html: STRIP_LINK_SECRETS_SCRIPT }} />;
}
