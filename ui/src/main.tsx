import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { boot } from './boot';
import { App } from './app';
import './styles.css';

const root = document.getElementById('root');
if (root)
  void boot(root, (session) => {
    createRoot(root).render(
      <StrictMode>
        <App session={session} />
      </StrictMode>,
    );
  });
