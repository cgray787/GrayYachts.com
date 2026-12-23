import type { Metadata } from "next";
import { Suspense } from "react";
import { Geist } from "next/font/google";
import { Cormorant_Garamond } from "next/font/google";
import "./globals.css";
import { GoogleAdsTag } from "@/lib/google-ads";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const cormorant = Cormorant_Garamond({
  variable: "--font-cormorant",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://grayyachts.com"),
  title: "Gray Yachts — Pacific Northwest's Premier Yacht Experience",
  description:
    "Cinematic yacht brokerage in the Pacific Northwest. Sell-side advisory, buy-side representation, drone cinematography, and full-spectrum yacht services.",
  openGraph: {
    title: "Gray Yachts",
    description: "Pacific Northwest's Premier Yacht Experience. Brokerage, cinematography, and full-spectrum yacht services.",
    url: "https://grayyachts.com",
    siteName: "Gray Yachts",
    locale: "en_US",
    type: "website",
    images: [{ url: "/sell/img/hero.jpg", width: 1600, height: 1062 }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Gray Yachts — Pacific Northwest's Premier Yacht Experience",
    description: "Cinematic yacht brokerage in the Pacific Northwest.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${cormorant.variable} antialiased`}
      >
        {children}
        <Suspense fallback={null}>
          <GoogleAdsTag />
        </Suspense>
      </body>
    </html>
  );
}
