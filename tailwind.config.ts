import type { Config } from 'tailwindcss';

export default {
  content: [
    './apps/extension/*.html',
    './apps/extension/src/**/*.{ts,tsx}',
    './apps/web/index.html',
    './apps/web/src/**/*.{ts,tsx}',
    './packages/report-map/src/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'Inter',
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'BlinkMacSystemFont',
          'Segoe UI',
          'sans-serif',
        ],
      },
    },
  },
  plugins: [],
} satisfies Config;
