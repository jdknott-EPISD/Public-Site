/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      // Same brand colors as the public site (public/css/styles.css :root)
      colors: {
        // Studio Remote: the website's cream, with navy writing. gold = selected or the main button;
        // live = on air, and nothing else but muted or delete; link = other things to tap
        remote: {
          bg: '#f5efe4',
          ink: '#10295e',
          panel: '#fbf7ee',
          raised: '#ffffff',
          line: '#ddd2bf',
          dim: '#56607a',
          link: '#0b50c4',
          gold: '#f2c654',
          live: '#d9262f',
          warn: '#a33a08'
        },
        church: {
          navy: '#10295e',
          'navy-deep': '#0b1d44',
          red: '#e6252e',
          'red-dark': '#c41d25',
          gold: '#e7bd49',
          blue: '#0861ef',
          cream: '#f6f0e4',
          paper: '#fffdf8',
          ink: '#18202d',
          muted: '#69727b',
          border: '#ded8cd'
        }
      },
      // Woven linen behind the Studio Remote (made by the browser, so there's no picture to load)
      backgroundImage: { linen: `url("data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%27260%27%20height=%27260%27%3E%3Cfilter%20id=%27f3%27%20x=%270%27%20y=%270%27%20width=%27100%25%27%20height=%27100%25%27%3E%3CfeTurbulence%20type=%27fractalNoise%27%20baseFrequency=%270.035%200.62%27%20numOctaves=%272%27%20seed=%273%27%20stitchTiles=%27stitch%27/%3E%3CfeColorMatrix%20values=%270%200%200%200%200.45%200%200%200%200%200.34%200%200%200%200%200.18%20.6%200%200%200%20-0.25%27/%3E%3C/filter%3E%3Crect%20width=%27260%27%20height=%27260%27%20filter=%27url%28%23f3%29%27/%3E%3Cfilter%20id=%27f8%27%20x=%270%27%20y=%270%27%20width=%27100%25%27%20height=%27100%25%27%3E%3CfeTurbulence%20type=%27fractalNoise%27%20baseFrequency=%270.62%200.035%27%20numOctaves=%272%27%20seed=%278%27%20stitchTiles=%27stitch%27/%3E%3CfeColorMatrix%20values=%270%200%200%200%200.45%200%200%200%200%200.34%200%200%200%200%200.18%20.6%200%200%200%20-0.25%27/%3E%3C/filter%3E%3Crect%20width=%27260%27%20height=%27260%27%20filter=%27url%28%23f8%29%27/%3E%3C/svg%3E")` },
      boxShadow: { card: '0 1px 2px rgb(16 41 94 / .08), 0 3px 10px rgb(16 41 94 / .06)' },
      fontFamily: {
        serif: ['"Libre Caslon Text"', 'Georgia', '"Times New Roman"', 'serif'],
        sans: ['Inter', 'system-ui', '-apple-system', '"Segoe UI"', 'Roboto', 'sans-serif']
      }
    }
  },
  plugins: []
};
