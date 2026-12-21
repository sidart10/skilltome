import { defineConfig } from 'astro/config';
import react from '@astrojs/react';

export default defineConfig({
  site: 'https://skilltome.dev',
  output: 'static',
  integrations: [react()],
});
