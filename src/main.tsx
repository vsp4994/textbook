import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { ThemeProvider } from './theme/ThemeContext';
import './index.css'
import './styles.scss';
import './mobile-glass.scss';
import './_theme-controls.scss';
import './_search-floating.scss';
import 'remixicon/fonts/remixicon.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Failed to find root element');
}

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </StrictMode>,
);
