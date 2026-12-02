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
      <BrandingProvider defaultTitle="ISP Admin">
      <QueryClientProvider client={queryClient}>
        <AuthProvider kind="staff">
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </AuthProvider>
      </QueryClientProvider>
      </BrandingProvider>
    </ThemeProvider>
  </StrictMode>,
);
