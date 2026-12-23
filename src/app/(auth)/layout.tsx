import type { Metadata } from "next";
import { StripLinkSecrets } from "./password-privacy";

// Sign-in pages have no search value; keep them out of results. The password
// pages can be reached from an email link, so no referrer leaves these pages.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function AuthLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <>
      <StripLinkSecrets />
      {children}
    </>
  );
}
