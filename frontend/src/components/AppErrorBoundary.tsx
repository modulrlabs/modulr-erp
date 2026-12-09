import React from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';
import { captureFrontendException } from '../lib/sentry';

interface AppErrorBoundaryProps {
  children: React.ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
}

export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    captureFrontendException(error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div
          role="alert"
          className="max-w-md w-full rounded-2xl border border-slate-200 bg-white p-7 shadow-lg text-center space-y-5"
        >
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
            <AlertTriangle className="h-7 w-7" aria-hidden="true" />
          </div>

          <div className="space-y-2">
            <h1 className="text-lg font-extrabold text-slate-900">
              Unexpected Application Error
            </h1>
            <p className="text-sm font-medium text-slate-700 leading-relaxed">
              යම් දෙයක් වැරදුණා. පිටුව refresh කරන්න / Something went wrong. Please refresh.
            </p>
          </div>

          <button
            type="button"
            onClick={this.handleReload}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-indigo-600 focus-visible:outline-offset-2 cursor-pointer"
          >
            <RotateCw className="h-4 w-4" aria-hidden="true" />
            <span>Reload</span>
          </button>
        </div>
      </div>
    );
  }
}
