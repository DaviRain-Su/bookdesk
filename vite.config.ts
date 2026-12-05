import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // 保留 ?url 资源导入，避免依赖预打包把翻译 JSON 当成对象。
  optimizeDeps: { exclude: ["@tldraw/assets"] },
  server: {
    // The app loads this address during `mygo dev` (devUrl in mygo.json).
    port: 5173,
    strictPort: true,
    watch: { ignored: ["**/.mygo/**", "**/build/**"] },
  },
});
