import type { Config } from 'tailwindcss';

// Navy, white, gray and muted green, per the HRIS design direction.
export default {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: { 50: '#eef3f9', 100: '#d6e2f0', 200: '#adc4e0', 300: '#7c9fc9', 400: '#4f78ac', 500: '#335d93', 600: '#264a78', 700: '#1e3a5f', 800: '#172d4a', 900: '#0f1f35' },
        sage: { 50: '#f1f6f2', 100: '#dcebe0', 200: '#bcd7c4', 300: '#93bca1', 400: '#6b9e7c', 500: '#4f8262', 600: '#3e684e', 700: '#335441', 800: '#2b4436', 900: '#24392e' },
      },
      fontFamily: { sans: ['"Segoe UI"', 'Inter', 'system-ui', '-apple-system', 'Roboto', 'Helvetica', 'Arial', 'sans-serif'] },
    },
  },
  plugins: [],
} satisfies Config;
