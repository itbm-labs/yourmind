import React from 'react';
import { AlertTriangle, RotateCcw, XCircle } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  description?: string;
  resetLabel?: string;
  resetKey?: string | null;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
  prevResetKey: string | null | undefined;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, prevResetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState,
  ): Partial<ErrorBoundaryState> | null {
    if (props.resetKey !== state.prevResetKey) {
      return {
        error: null,
        prevResetKey: props.resetKey,
      };
    }
    return null;
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('YourMind render error caught by ErrorBoundary:', error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  private handleReload = () => {
    window.location.reload();
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    const title = this.props.title ?? 'Something went wrong';
    const description =
      this.props.description ??
      'An unexpected error occurred while rendering this view. Your vault files on disk are safe.';

    return (
      <div className="error-boundary-shell" role="alert">
        <div className="empty-card floating-chrome error-boundary-card">
          <div className="error-boundary-icon">
            <AlertTriangle size={24} />
          </div>
          <h1 className="empty-title">{title}</h1>
          <p className="empty-desc">{description}</p>
          {error.message && (
            <div className="error-banner error-boundary-detail">{error.message}</div>
          )}
          <div className="empty-actions">
            {this.props.onReset && (
              <button
                type="button"
                className="btn-primary"
                onClick={this.handleReset}
              >
                <XCircle size={15} />
                <span>{this.props.resetLabel ?? 'Close problematic map'}</span>
              </button>
            )}
            <button
              type="button"
              className={this.props.onReset ? 'btn-secondary' : 'btn-primary'}
              onClick={this.handleReload}
            >
              <RotateCcw size={15} />
              <span>Reload application</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
