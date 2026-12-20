import { defineConfig } from 'astro/config';
import react from '@astrojs/react';

export default defineConfig({
  site: 'https://kisuke.ai',
  output: 'static',
  integrations: [react()],
});
