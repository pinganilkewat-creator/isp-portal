import type { StaffProfile } from '@isp/shared';
import { FullPageSpinner, useAuth } from '@isp/ui';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { Layout } from './components/Layout';
import { NAV } from './nav';
import { userCan } from './components/ui';
import { BillingPage } from './pages/billing/BillingPage';
import { PrintPage } from './pages/billing/PrintPage';
import { WalletPage } from './pages/billing/WalletPage';
import { ResellersPage } from './pages/ResellersPage';
import { DeviceDetailPage } from './pages/devices/DeviceDetailPage';
import { DevicesPage } from './pages/devices/DevicesPage';
import { ComingSoonPage } from './pages/ComingSoonPage';
import { CustomerDetailPage } from './pages/CustomerDetailPage';
import { CustomersPage } from './pages/CustomersPage';
import { ImportPage } from './pages/customers/ImportPage';
import { PromisesPage } from './pages/reports/PromisesPage';
import { NotificationsPage } from './pages/notifications/NotificationsPage';
import { MyJobsPage, WorkReportPage } from './pages/ops/Jobs';
import { OltDevicesPage, OltProvisioningPage } from './pages/network/OltPages';
import { IpamPage, NetworkStatusPage } from './pages/network/InfraPages';
import { FiberMapPage } from './pages/network/FiberMapPage';
import { TopUsersPage } from './pages/reports/TopUsersPage';
import { SystemHealthPage } from './pages/settings/SystemHealthPage';
import { FieldJobPage, FieldJobsPage } from './pages/field/FieldApp';
import { DashboardPage } from './pages/DashboardPage';
import { IpPoolsPage } from './pages/IpPoolsPage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { InstallationsPage } from './pages/ops/InstallationsPage';
import { InventoryPage } from './pages/ops/InventoryPage';
import { EquipmentRecoveryPage } from './pages/ops/Equipment';
import { AlertsPage } from './pages/AlertsPage';
import { ReportsPage } from './pages/ops/ReportsPage';
import { BranchesPage, RolesPage } from './pages/admin/OrgPages';
import { DidNotRenewPage, ForecastPage, OutstandingPage, RenewalRequestsPage } from './pages/reports/FollowupPages';
import { MoneyChangesPage, RevenuePage, StaffActivityPage, UpgradesPage } from './pages/reports/InsightsPages';
import { AuditPage, RadiusAuthPage, SessionLogPage } from './pages/reports/LogPages';
import { TicketDetailPage, TicketsPage } from './pages/ops/TicketsPage';
import { PlansPage } from './pages/PlansPage';
import { RoutersPage } from './pages/RoutersPage';
import { SecurityPage } from './pages/SecurityPage';
import { SessionsPage } from './pages/SessionsPage';
import { SettingsPage } from './pages/SettingsPage';
import { StaffPage } from './pages/StaffPage';

const PAGES: Record<string, ReactNode> = {
  '/': <DashboardPage />,
  '/customers': <CustomersPage />,
  '/promises': <PromisesPage />,
  '/notifications': <NotificationsPage />,
  '/jobs': <MyJobsPage />,
  '/olts': <OltDevicesPage />,
  '/olts/provisioning': <OltProvisioningPage />,
  '/network-status': <NetworkStatusPage />,
  '/ipam': <IpamPage />,
  '/fiber-map': <FiberMapPage />,
  '/reports/work': <WorkReportPage />,
  '/sessions': <SessionsPage />,
  '/plans': <PlansPage />,
  '/routers': <RoutersPage />,
  '/ip-pools': <IpPoolsPage />,
  '/billing': <BillingPage />,
  '/wallets': <WalletPage />,
  '/resellers': <ResellersPage />,
  '/devices': <DevicesPage />,
  '/tickets': <TicketsPage />,
  '/installations': <InstallationsPage />,
  '/inventory': <InventoryPage />,
  '/equipment-recovery': <EquipmentRecoveryPage />,
  '/reports': <ReportsPage />,
  '/reports/did-not-renew': <DidNotRenewPage />,
  '/reports/renewal-requests': <RenewalRequestsPage />,
  '/reports/outstanding': <OutstandingPage />,
  '/reports/forecast': <ForecastPage />,
  '/reports/revenue': <RevenuePage />,
  '/reports/staff': <StaffActivityPage />,
  '/reports/money-changes': <MoneyChangesPage />,
  '/reports/upgrades': <UpgradesPage />,
  '/reports/top-users': <TopUsersPage />,
  '/system-health': <SystemHealthPage />,
  '/logs/auth': <RadiusAuthPage />,
  '/logs/sessions': <SessionLogPage />,
  '/staff': <StaffPage />,
  '/roles': <RolesPage />,
  '/branches': <BranchesPage />,
  '/audit': <AuditPage />,
  '/settings': <SettingsPage />,
  '/security': <SecurityPage />,
};

export function App() {
  const { status, user } = useAuth<StaffProfile>();
  const location = useLocation();

  if (status === 'loading') return <FullPageSpinner />;

  if (status === 'anon') {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname }} />} />
      </Routes>
    );
  }

  // A two-factor rule in force: until it's set up, only My security is reachable (the API enforces this too).
  const locked = Boolean(user && !user.totpEnabled && user.twoFactorRequiredFrom && new Date(user.twoFactorRequiredFrom) <= new Date());
  if (locked) {
    return (
      <Routes>
        <Route element={<Layout />}>
          <Route path="/security" element={<SecurityPage />} />
          <Route path="*" element={<Navigate to="/security" replace />} />
        </Route>
      </Routes>
    );
  }

  const allowed = NAV.filter((n) => !n.permission || userCan(user, n.permission));

  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/" replace />} />
      {userCan(user, 'billing.read') && (
        <>
          <Route path="/print/invoice/:id" element={<PrintPage kind="invoice" />} />
          <Route path="/print/receipt/:id" element={<PrintPage kind="receipt" />} />
        </>
      )}
      {userCan(user, 'tickets.read') && (
        <>
          <Route path="/field" element={<FieldJobsPage />} />
          <Route path="/field/:kind/:id" element={<FieldJobPage />} />
        </>
      )}
      <Route element={<Layout />}>
        {allowed.filter((item) => item.to !== '/field').map((item) => (
          <Route
            key={item.to}
            path={item.to}
            element={item.phase ? <ComingSoonPage item={item} /> : (PAGES[item.to] ?? <NotFoundPage />)}
          />
        ))}
        {userCan(user, 'customers.bulk') && userCan(user, 'customers.write') && <Route path="/customers/import" element={<ImportPage />} />}
        {userCan(user, 'customers.read') && <Route path="/customers/:id" element={<CustomerDetailPage />} />}
        <Route path="/alerts" element={<AlertsPage />} />
        {userCan(user, 'devices.read') && <Route path="/devices/:id" element={<DeviceDetailPage />} />}
        {userCan(user, 'tickets.read') && <Route path="/tickets/:id" element={<TicketDetailPage />} />}
        {userCan(user, 'settings.manage') && <Route path="/settings/:section" element={<SettingsPage />} />}
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
