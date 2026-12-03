import fs from "node:fs";
import path from "node:path";

const rootRelative = path.resolve(process.cwd(), "Frontend/tailwind.config.ts");
const tailwindConfig = fs.existsSync(rootRelative)
  ? rootRelative
  : path.resolve(process.cwd(), "tailwind.config.ts");

/** @type {import('postcss-load-config').Config} */
const config = {
  plugins: {
    tailwindcss: { config: tailwindConfig },
    autoprefixer: {},
  },
};

export default config;
