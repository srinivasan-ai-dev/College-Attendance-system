import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/**/*.{js,ts,jsx,tsx,mdx}",
    "./Frontend/src/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-inter)", "system-ui", "sans-serif"],
        mono: ["var(--font-jetbrains-mono)", "monospace"],
      },
      colors: {
        canvas: "#0B1120",
        surface: "#151F38",
        ink: "#F8FAFC",
        muted: "#94A3B8",
        border: "rgba(255, 255, 255, 0.14)",
      },
    },
  },
  plugins: [],
};

export default config;
