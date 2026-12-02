import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, BrandingProvider, ThemeProvider } from '@isp/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <BrandingProvider defaultTitle="My Internet">
      <QueryClientProvider client={queryClient}>
        <AuthProvider kind="customer">
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </AuthProvider>
      </QueryClientProvider>
      </BrandingProvider>
    </ThemeProvider>
  </StrictMode>,
);

// Register the service worker in production builds only, so dev reloads stay fresh.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* the portal still works without it */
    });
  });
}
