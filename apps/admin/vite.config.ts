import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    // Same-origin /api keeps the refresh cookie first-party and avoids CORS in development.
    proxy: { '/api': 'http://localhost:3000' },
  },
});
