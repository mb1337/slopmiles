import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { registerPwaServiceWorker } from './lib/pwa';
import { applyInitialStoredTheme } from './lib/themes';
import { ErrorBoundary } from './components/ErrorBoundary';
import App from './App';

applyInitialStoredTheme();
registerPwaServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
