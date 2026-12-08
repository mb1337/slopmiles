import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { registerPwaServiceWorker } from './lib/pwa';
import { applyInitialStoredTheme } from './lib/themes';
import App from './App';

applyInitialStoredTheme();
registerPwaServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
