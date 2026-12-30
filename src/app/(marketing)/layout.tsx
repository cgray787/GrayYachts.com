import Script from "next/script";
import Navbar from "@/components/marketing/navbar";
import Footer from "@/components/marketing/footer";

export default function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <Navbar />
      <main>{children}</main>
      <Footer />
      {/* Public pages only: never the portal, login or password pages. */}
      <Script src="/gy-analytics.js" strategy="afterInteractive" />
    </>
  );
}
