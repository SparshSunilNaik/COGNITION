import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/archivo/wdth-italic.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/conversation.css';
import './styles/composer.css';
import './styles/markdown.css';
import './styles/overlays.css';
import './styles/immersion.css';
import './styles/architect.css';
import { App } from './App';
import { adoptKeyFromLocation } from './lib/api';

adoptKeyFromLocation();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
