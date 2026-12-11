import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 各页面从本地数据服务读取记录，入口位于 src/api/local-service.ts。
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 关掉自动打开页面：起服务时只打印地址，不拉起浏览器
    open: false,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    manifest: 'audit-build-manifest.json',
    rollupOptions: {
      input: {
        app: 'index.html',
        desk: 'desk.html',
        deskLegacy: 'desk-legacy.html',
        auditLab: 'audit-lab.html',
        chunkTrials: 'chunk-trials.html',
      },
    },
    sourcemap: false,
  },
})
