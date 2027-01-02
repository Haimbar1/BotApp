import {lazy, StrictMode, Suspense} from 'react';
import {createRoot} from 'react-dom/client';
import './index.css';
import { startFloatingClose } from './floatingClose';

// /start and /d/<id>: the public demo of a visitor's bot. Everything else is the system itself.
const isDemo = /^\/(start|d\/[\w-]+)\/?$/.test(window.location.pathname);
const Page = lazy(() => (isDemo ? import('./demo/DemoApp') : import('./App')));

// a popup's X stays in reach when the popup is scrolled
if (!isDemo) startFloatingClose();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  </StrictMode>,
);
