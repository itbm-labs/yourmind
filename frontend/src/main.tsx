import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './desktop.css';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary
      title="YourMind encountered an unexpected error"
      description="Something went wrong while rendering the application. Your vault files on disk have not been affected."
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
