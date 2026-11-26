import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Store Doctor — Shopify store audit",
  description: "Paste in a store URL, get a ranked list of what's costing that merchant money — each finding with the exact evidence.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
