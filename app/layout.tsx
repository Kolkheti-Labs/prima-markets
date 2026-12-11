import type { Metadata } from "next";
import "./styles.css";

export const metadata: Metadata = {
  title: "DCX-PERP · Prima Markets",
  description: "Trade the data center expansion index on local Solana.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
