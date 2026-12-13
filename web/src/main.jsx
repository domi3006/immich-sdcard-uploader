import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { exposeForTests } from './lib/controller.js';
import { Sha1 } from './lib/sha1.js';
import './styles.css';

// Einmal pro Seitenaufruf (advanced-init-once)
exposeForTests();
window.Sha1 = Sha1; // für die automatisierten Tests (Vergleich mit Node-crypto)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
