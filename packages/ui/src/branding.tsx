import { brandScale, type PublicBranding } from '@isp/shared';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

const BrandingContext = createContext<{ branding: PublicBranding | null; reload(): void }>({ branding: null, reload: () => undefined });

/** Applies the ISP's colour, tab title and favicon. The brand colour stands in for Tailwind's indigo scale. */
function apply(b: PublicBranding, defaultTitle: string) {
  const root = document.documentElement;
  const scale = b.color ? brandScale(b.color) : {};
  for (const step of ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950']) {
    if (scale[step]) root.style.setProperty(`--color-indigo-${step}`, scale[step]);
    else root.style.removeProperty(`--color-indigo-${step}`);
  }
  document.title = b.tabTitle || b.appName || defaultTitle;
  if (b.urls.favicon) {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = b.urls.favicon;
  }
}

/** Loads branding before sign-in (it is public) and applies it. */
export function BrandingProvider({ defaultTitle, children }: { defaultTitle: string; children: ReactNode }) {
  const [branding, setBranding] = useState<PublicBranding | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    fetch('/api/branding')
      .then((r) => (r.ok ? (r.json() as Promise<PublicBranding>) : null))
      .then((b) => {
        if (b && live) {
          setBranding(b);
          apply(b, defaultTitle);
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [n, defaultTitle]);
  return <BrandingContext.Provider value={{ branding, reload: () => setN((x) => x + 1) }}>{children}</BrandingContext.Provider>;
}

export const useBranding = () => useContext(BrandingContext);

/** Logo (or the default icon) and the ISP's name. */
export function BrandMark({ fallbackName, fallbackIcon, size = 'md', dark = false }: { fallbackName: string; fallbackIcon: string; size?: 'md' | 'lg'; dark?: boolean }) {
  const { branding } = useBranding();
  const logo = (dark && branding?.urls.logoDark) || branding?.urls.icon || branding?.urls.logo;
  const name = branding?.appName || fallbackName;
  const cls = size === 'lg' ? 'h-12 w-12' : 'h-7 w-7';
  return (
    <>
      <img src={logo || fallbackIcon} alt="" className={`${cls} rounded object-contain`} />
      <span className={size === 'lg' ? 'text-xl font-semibold' : 'font-semibold'}>{name}</span>
    </>
  );
}

/**
 * Sign-in page frame: logo, the ISP's headline and message, an optional background picture
 * (split layout), support contacts and the optional "Powered by" line.
 */
export function SignInFrame({ defaultTitle, defaultSubtitle, icon, toggle, children }: { defaultTitle: string; defaultSubtitle: string; icon: string; toggle: ReactNode; children: ReactNode }) {
  const { branding: b } = useBranding();
  const split = b?.signInLayout === 'split';
  const logo = b?.urls.logo || b?.urls.icon || icon;
  const support = [b?.supportPhone, b?.supportEmail].filter(Boolean).join(' · ');
  const panel = (
    <div className="w-full max-w-sm">
      <div className="mb-8 flex flex-col items-center gap-3 text-center">
        <img src={logo} alt="" className="h-12 max-w-[12rem] object-contain" />
        <div>
          <h1 className="text-xl font-semibold">{b?.signInHeadline || b?.appName || defaultTitle}</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{b?.signInMessage || defaultSubtitle}</p>
        </div>
      </div>
      {children}
      {(support || b?.supportLink) && (
        <p className="mt-4 text-center text-xs text-slate-500">
          Need help? {support}
          {b?.supportLink && (
            <>
              {support && ' · '}
              <a href={b.supportLink} target="_blank" rel="noreferrer" className="underline">Help</a>
            </>
          )}
        </p>
      )}
      {b?.appName && b.showPoweredBy && <p className="mt-2 text-center text-[11px] text-slate-400">Powered by ISP Billing &amp; Network Management</p>}
    </div>
  );
  return (
    <div className="flex min-h-screen">
      {split && b?.urls.background && <div className="hidden flex-1 bg-cover bg-center lg:block" style={{ backgroundImage: `url(${b.urls.background})` }} aria-hidden />}
      <div className="relative flex flex-1 items-center justify-center p-4" style={!split && b?.urls.background ? { backgroundImage: `url(${b.urls.background})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}>
        <div className="absolute right-4 top-4">{toggle}</div>
        {panel}
      </div>
    </div>
  );
}
