import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
	root: "web",
	build: {
		outDir: "../dist/web",
		emptyOutDir: true,
	},
	plugins: [react(), tailwindcss()],
	resolve: {
		alias: {
			"@shared": new URL("../src/shared", import.meta.url).pathname,
		},
	},
	server: {
		proxy: {
			"/api": "http://127.0.0.1:4777",
		},
	},
});
