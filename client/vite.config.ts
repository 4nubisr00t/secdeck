import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
	root: __dirname,
	plugins: [tailwindcss(), react()],
	build: {
		outDir: path.resolve(__dirname, "../dist/client"),
		emptyOutDir: true,
		rollupOptions: {
			output: {
				manualChunks(id) {
					if (!id.includes("node_modules")) return undefined;
					if (id.includes("@xyflow") || id.includes("@dagrejs")) return "vendor-flow";
					if (id.includes("@xterm")) return "vendor-xterm";
					if (id.includes("highlight.js") || id.includes("/marked/")) return "vendor-markdown";
					if (id.includes("lucide-react")) return "vendor-icons";
					if (
						id.includes("/react/") ||
						id.includes("/react-dom/") ||
						id.includes("/scheduler/") ||
						id.includes("/zustand/")
					) {
						return "vendor-react";
					}
					return undefined;
				},
			},
		},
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
