import React, { useState } from 'react';
import { ImperalUIProvider, registerAllComponents } from '@imperal/ui-kit';
import '../../styles/index.css';
import '../mobile/mobile.css';
import type { MobilePrimaryTab } from '../mobile/MobileBottomNav';
import { MobileShellFrame } from '../mobile/MobileShellFrame';
import type { VerificationSection } from './types';
import { VerificationCenterView } from './VerificationCenterView';

registerAllComponents();

const VALID_SECTIONS = new Set<VerificationSection>([
  'all',
  'approvals',
  'device',
  'sessions',
  'agents',
]);

export function VerificationPreviewApp(): React.ReactElement {
  const params = new URLSearchParams(window.location.search);
  const theme = params.get('theme') === 'light' ? 'light' : 'dark';
  const mode = params.get('mode') === 'desktop' ? 'desktop' : 'mobile';
  const lang = params.get('lang') === 'en' ? 'en' : 'ru';
  const rawSection = params.get('section') as VerificationSection | null;
  const initialSection: VerificationSection =
    rawSection && VALID_SECTIONS.has(rawSection) ? rawSection : 'all';
  const [activeTab, setActiveTab] = useState<MobilePrimaryTab>('verify');

  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.classList.toggle('dark', theme === 'dark');

  const content = (
    <VerificationCenterView
      token={null}
      language={lang}
      previewMode={true}
      compact={mode === 'mobile'}
      initialSection={initialSection}
    />
  );

  return (
    <ImperalUIProvider theme={theme} locale={lang}>
      {mode === 'mobile' ? (
        <MobileShellFrame
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          locale={lang}
          title="Webbee"
          verifyBadgeCount={2}
        >
          {content}
        </MobileShellFrame>
      ) : (
        <div
          className="h-screen w-screen overflow-y-auto"
          style={{
            background: 'var(--imp-color-surface-0)',
            color: 'var(--imp-color-text)',
          }}
        >
          {content}
        </div>
      )}
    </ImperalUIProvider>
  );
}
