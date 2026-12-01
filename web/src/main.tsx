import { installDialogClosedByPolyfill } from '@seth/pwa-kit/dialog';
import { ErrorBoundary } from '@seth/pwa-kit/error-boundary';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { logEvent } from './debugLog.ts';
import './reloadBanner.ts';
import './styles.css';

installDialogClosedByPolyfill();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary
      onError={(error, info) =>
        logEvent('react-error', {
          message: error.message,
          stack: error.stack,
          componentStack: info.componentStack,
        })
      }
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
