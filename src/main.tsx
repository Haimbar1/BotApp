import {lazy, StrictMode, Suspense} from 'react';
import {createRoot} from 'react-dom/client';
import './index.css';
import { startFloatingClose } from './floatingClose';

// /start and /d/<id>: the public demo of a visitor's bot; /my: the bot a customer opened from it; /w/<id>: that bot's
// chat inside the customer's own site. Everything else is the system itself.
const path = window.location.pathname;
const own = /^\/(start|d\/[\w-]+)\/?$/.test(path) ? 'demo' : /^\/my\/?$/.test(path) ? 'my' : /^\/w\/[\w-]+\/?$/.test(path) ? 'chat' : '';
const Page = lazy(() =>
  own === 'demo' ? import('./demo/DemoApp') : own === 'my' ? import('./my/MyApp') : own === 'chat' ? import('./my/SiteChat') : import('./App'),
);

// a popup's X stays in reach when the popup is scrolled
if (!own) startFloatingClose();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  </StrictMode>,
);
