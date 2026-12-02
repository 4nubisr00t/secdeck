import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
	root: __dirname,
	plugins: [react()],
	build: {
		outDir: path.resolve(__dirname, "../dist/client"),
		emptyOutDir: true,
	},
	server: {
		host: "127.0.0.1",
		port: 5173,
		proxy: {
			"/api": "http://127.0.0.1:4100",
			"/ws": {
				target: "ws://127.0.0.1:4100",
				ws: true,
			},
		},
	},
});
