import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'fs';
import path from 'path';

function readAppVersion(): string {
  try {
    const cargo = fs.readFileSync(path.resolve(__dirname, './src-tauri/Cargo.toml'), 'utf8');
    const match = cargo.match(/^\s*version\s*=\s*"([^"]+)"/m);
    if (match?.[1]) return match[1].trim();
  } catch {
    // fallback to package.json
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, './package.json'), 'utf8')) as {
      version?: string;
    };
    if (pkg.version) return pkg.version.trim();
  } catch {
    // ignore
  }
  return '0.0.0-dev';
}

const APP_VERSION = readAppVersion();

// https://vite.dev/config/
export default defineConfig({
  clearScreen: false,
  define: {
    __WEBBEE_APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  plugins: [
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 1421,
    strictPort: true,
    host: '127.0.0.1',
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    target: 'safari15',
    minify: !process.env.TAURI_ENV_DEBUG ? 'esbuild' : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
