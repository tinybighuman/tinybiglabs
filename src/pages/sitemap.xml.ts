import { readdirSync } from 'node:fs';
import type { APIRoute } from 'astro';

// Every .astro page except the 404, so new pages are added automatically.
// Read from disk: import.meta.glob would pull every page's CSS into a shared bundle.
const pages = (readdirSync('src/pages', { recursive: true }) as string[])
  .filter((file) => file.endsWith('.astro') && file !== '404.astro')
  .map((file) => file.replace(/(index)?\.astro$/, ''))
  .map((path) => (path && !path.endsWith('/') ? `${path}/` : path))
  .sort();

export const GET: APIRoute = ({ site }) =>
  new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map((path) => `  <url><loc>${new URL(path, site)}</loc></url>`).join('\n')}
</urlset>
`,
    { headers: { 'Content-Type': 'application/xml' } },
  );
