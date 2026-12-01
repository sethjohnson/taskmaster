import { installReloadBanner } from '@seth/pwa-kit/reload';

export const reloadBanner = installReloadBanner({
  enabled: import.meta.env.PROD,
  serviceWorker: { url: '/sw.js', updateOnVisible: true },
  style: {
    bg: 'var(--surface-elevated, #1e293b)',
    color: 'var(--text, #f1f5f9)',
    border: 'var(--border, #263248)',
    buttonBg: 'var(--accent, #38bdf8)',
    buttonColor: '#0b1120',
  },
});
