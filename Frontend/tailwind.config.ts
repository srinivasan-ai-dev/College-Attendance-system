import type { Config } from "tailwindcss";
import path from "node:path";

const contentGlob = path
  .join(__dirname, "src/**/*.{js,ts,jsx,tsx,mdx}")
  .replace(/\\/g, "/");

const config: Config = {
  content: [contentGlob],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-inter)", "system-ui", "sans-serif"],
        mono: ["var(--font-jetbrains-mono)", "monospace"],
      },
      colors: {
        canvas: "#FAFAFA",
        surface: "#FFFFFF",
        ink: "#09090B",
        muted: "#71717A",
        border: "#E5E7EB",
      },
    },
  },
  plugins: [],
};

export default config;
