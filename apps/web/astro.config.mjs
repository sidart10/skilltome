import { defineConfig } from 'astro/config';
import react from '@astrojs/react';

export default defineConfig({
  site: 'https://forma.example',
  output: 'static',
  integrations: [react()],
});
