// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { exposeForTests } from './lib/controller.js';
import { Sha1 } from './lib/sha1.js';
import './styles.css';

// Once per page load (advanced-init-once)
exposeForTests();
window.Sha1 = Sha1; // for the automated tests (comparison with Node crypto)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
