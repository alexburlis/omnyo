import { resolve } from "node:path";
import config from "../../../apps/server/vitest.config";

config.root = resolve(import.meta.dirname, "../../../apps/server");

config.resolve = { ...config.resolve, conditions: ["node"] };

export default config;
