import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerAllComponents } from '@imperal/ui-kit';
import { AppIconSourceContext } from '@imperal/ui-kit/shell';
import { Button } from '@imperal/ui-kit/controls';
import { mobileAppIconSource } from './lib/appIconSvg';
import './lib/ui-helpers';
import App from './App';
import './styles/index.css';

// Ensure all Imperal UI Kit declarative components are registered
registerAllComponents();

interface RootBoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  RootBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): RootBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[Webbee Mobile] Uncaught render error:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-[100dvh] w-screen flex flex-col items-center justify-center p-6 text-center gap-3 pane-app text-body select-text">
          <div className="text-sm font-semibold text-body">
            Webbee Mobile encountered a render error
          </div>
          <pre className="max-w-md w-full overflow-auto surface border p-3 text-left text-xs font-mono text-muted">
            {this.state.error.message}
          </pre>
          <Button
            variant="primary"
            onClick={() => window.location.reload()}
            className="border text-sm"
          >
            Reload
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <AppIconSourceContext.Provider value={mobileAppIconSource}>
        <App />
      </AppIconSourceContext.Provider>
    </RootErrorBoundary>
  </React.StrictMode>
);
