import type { Metadata } from "next";
import { Radio_Canada_Big } from "next/font/google";
import "./globals.css";
import { BrandTheme } from "@/components/brand-theme";
import { RouteGate } from "@/components/route-gate";
import { BRAND_BOOT_SCRIPT } from "@/lib/brand";
import { APP, LOCALE } from "@/lib/config";

// Tipografía del diseño de Burger King (dic-2026).
const sans = Radio_Canada_Big({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: `${APP.name} · Control de asistencia`,
  description: APP.tagline,
  manifest: "/manifest.webmanifest",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang={LOCALE} className={`${sans.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BRAND_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-full">
        <BrandTheme />
        <RouteGate>{children}</RouteGate>
      </body>
    </html>
  );
}
