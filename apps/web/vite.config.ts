import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** Génère le service worker avec la liste exacte des fichiers de cette version. */
function serviceWorker(): Plugin {
  return {
    name: 'edumanage-service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      // Seuls les caractères latins sont utiles en français : les autres polices ne sont pas gardées hors connexion.
      // Le dessin du QR code ne sert qu'en ligne, une fois : il n'est pas téléchargé d'avance.
      const online = (f: string) => { const c = bundle[f]; return c?.type === 'chunk' && c.moduleIds.some((m) => m.includes('/uqr/')); };
      const useful = (f: string) => !online(f) && f.startsWith('assets/') && !f.endsWith('.map') && (!f.endsWith('.woff2') || /-latin-(?!ext)/.test(f));
      const files = ['/index.html', '/icon.svg', '/manifest.webmanifest', ...Object.keys(bundle).filter(useful).map((f) => `/${f}`)].sort();
      const template = readFileSync(new URL('./sw.template.js', import.meta.url), 'utf8');
      const version = createHash('sha256').update(files.join() + template + readFileSync(new URL('./index.html', import.meta.url), 'utf8')).digest('hex').slice(0, 12);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: template.replace('__VERSION__', version).replace('__FILES__', JSON.stringify(files)) });
    },
  };
}

export default defineConfig({
  plugins: [serviceWorker()],
  esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
  resolve: { alias: { react: 'preact/compat', 'react-dom': 'preact/compat' } },
  build: { target: 'es2020', assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  server: { port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3000' } },
});
