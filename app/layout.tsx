import type { Metadata } from "next";
import "./styles.css";

export const metadata: Metadata = {
  title: "DCX-PERP · Prima Markets",
  description: "Explore the DCX-PERP market and a historical devnet trading, oracle and settlement replay.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
