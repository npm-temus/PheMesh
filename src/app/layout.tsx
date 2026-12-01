import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { Geist, Geist_Mono } from "next/font/google";
import NavigationFeedback from "@/components/NavigationFeedback";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import "./globals.css";

const geist = Geist({
  subsets: ["latin"],
  variable: "--font-geist",
  display: "swap",
});

const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
  display: "swap",
});

function resolveMetadataBase(): URL {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim() || process.env.PUBLIC_ORIGIN?.trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed;
    } catch {
      // Fall back to localhost when the configured origin is malformed.
    }
  }
  return new URL("http://localhost:3000");
}

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const dataset = getLocalDataset();
  const title = `${dataset.name} · PheMesh`;
  return {
    metadataBase: resolveMetadataBase(),
    title,
    description: dataset.description,
    openGraph: {
      title,
      description: dataset.description,
      siteName: "PheMesh",
      type: "website",
    },
    twitter: {
      card: "summary",
      title,
      description: dataset.description,
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`}>
      <body className="antialiased">
        <Suspense fallback={null}>
          <NavigationFeedback />
        </Suspense>
        {children}
      </body>
    </html>
  );
}
