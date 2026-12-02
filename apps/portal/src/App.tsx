import { FullPageSpinner, useAuth } from '@isp/ui';
import { Navigate, Route, Routes } from 'react-router';
import { Shell } from './Shell';
import { AccountPage } from './pages/AccountPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { MessagesPage } from './pages/MessagesPage';
import { SupportPage, SupportTicketPage } from './pages/SupportPage';
import { WifiPage } from './pages/WifiPage';

export function App() {
  const { status } = useAuth();

  if (status === 'loading') return <FullPageSpinner />;

  if (status === 'anon') {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route element={<Shell />}>
        <Route index element={<HomePage />} />
        <Route path="wifi" element={<WifiPage />} />
        <Route path="messages" element={<MessagesPage />} />
        <Route path="support" element={<SupportPage />} />
        <Route path="support/:id" element={<SupportTicketPage />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
