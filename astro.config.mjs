import { defineConfig } from 'astro/config';
import tailwind from '@astrojs/tailwind';

export default defineConfig({
  site: 'https://tinybiglabs.com',
  integrations: [tailwind()],
  output: 'static',
});
