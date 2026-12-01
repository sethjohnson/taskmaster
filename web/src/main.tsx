import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

// Safari fallback for <dialog closedby="any"> per modern-web-guidance
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e: PointerEvent, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let activeOutsideDialog: HTMLDialogElement | null = null;
  document.addEventListener('pointerdown', (e) => {
    const target = e.target;
    if (target instanceof HTMLDialogElement && target.getAttribute('closedby') === 'any') {
      activeOutsideDialog = outside(e, target) ? target : null;
    } else {
      activeOutsideDialog = null;
    }
  });
  document.addEventListener('pointerup', (e) => {
    if (activeOutsideDialog && outside(e, activeOutsideDialog)) {
      activeOutsideDialog.close();
    }
    activeOutsideDialog = null;
  });
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    });
    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            void reg.update();
          }
        });
      })
      .catch(() => undefined);
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
