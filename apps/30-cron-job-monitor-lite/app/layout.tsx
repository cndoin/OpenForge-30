import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Cron Monitor Lite",
  description: "Cron Monitor Lite - self-hosted open source, part of OpenForge-30",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
