import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pairly — mini-games for two",
  description: "Play short games with your partner inside Claude or ChatGPT.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
