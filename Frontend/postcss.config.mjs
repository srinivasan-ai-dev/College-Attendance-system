import { fileURLToPath } from "node:url";

const tailwindConfigPath = fileURLToPath(
  new URL("./tailwind.config.ts", import.meta.url)
);

const config = {
  plugins: {
    tailwindcss: { config: tailwindConfigPath },
    autoprefixer: {},
  },
};

export default config;
