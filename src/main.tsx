import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { startFloatingClose } from './floatingClose';

// a popup's X stays in reach when the popup is scrolled
startFloatingClose();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
