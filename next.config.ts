import type { NextConfig } from "next";

const config: NextConfig = {
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Local runtime keypairs must stay out of the files collected by Next's build.
  outputFileTracingExcludes: {
    "/*": ["./target/**", "./.prima/**", "**/admin.json", "**/faucet.json", "**/challenger.json", "**/maker.json"],
  },
};

export default config;
