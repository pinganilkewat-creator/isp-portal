import type { DeviceDetail } from '@isp/shared';
import { Card, OpticalBadge } from '@isp/ui';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { OnlineDot, useStaff } from '../../components/ui';
import { ago, useThresholds } from './DevicesPage';

/** Small ONT summary on a customer's page. */
export function CustomerDeviceCard({ customerId }: { customerId: string }) {
  const { api, can } = useStaff();
  const thresholds = useThresholds();
  const d = useQuery({ queryKey: ['customer-device', customerId], queryFn: () => api.get<DeviceDetail | null>(`/customers/${customerId}/device`), enabled: can('devices.read') });
  if (!can('devices.read')) return null;
  const x = d.data;
  return (
    <Card title="ONT">
      {!x ? (
        <p className="text-sm text-slate-500">{d.isLoading ? 'Loading…' : 'No ONT linked. ONTs that report this customer’s PPPoE username link automatically.'}</p>
      ) : (
        <div className="space-y-2 text-sm">
          <Link to={`/devices/${x.id}`} className="flex items-center gap-2 font-medium text-indigo-600 hover:underline dark:text-indigo-400">
            <OnlineDot online={x.online} /> {x.manufacturer.replace(/ Technologies Co\., Ltd\.$/, '')} {x.productClass}
          </Link>
          <p className="font-mono text-xs text-slate-500">{x.serialNumber} · last contact {ago(x.lastInformAt)}</p>
          <p className="flex items-center gap-2">
            <span className="tabular-nums">{x.rxPowerDbm !== null ? `${x.rxPowerDbm.toFixed(2)} dBm` : 'No reading'}</span>
            <OpticalBadge rx={x.rxPowerDbm} thresholds={thresholds} />
          </p>
          <p className="text-xs text-slate-500">Wi-Fi: {x.ssid24 ?? '—'}{x.ssid5 ? ` / ${x.ssid5}` : ''}</p>
        </div>
      )}
    </Card>
  );
}
