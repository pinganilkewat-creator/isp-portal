import { Card } from '@isp/ui';
import { PageHeader } from '../components/PageHeader';
import type { NavItem } from '../nav';

const PHASE_NAMES: Record<number, string> = {
  2: 'Network core (FreeRADIUS + MikroTik)',
  3: 'Billing',
  4: 'GenieACS and customer portal',
  5: 'Operations',
};

export function ComingSoonPage({ item }: { item: NavItem }) {
  const Icon = item.icon;
  return (
    <>
      <PageHeader title={item.label} />
      <Card>
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <Icon size={32} className="text-slate-400" aria-hidden />
          <p className="font-medium">Coming in phase {item.phase}</p>
          <p className="max-w-sm text-sm text-slate-600 dark:text-slate-400">
            This screen is part of {item.phase ? PHASE_NAMES[item.phase] : 'a later phase'}.
          </p>
        </div>
      </Card>
    </>
  );
}
