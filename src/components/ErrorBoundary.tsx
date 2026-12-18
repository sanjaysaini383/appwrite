import { Component, type ErrorInfo, type ReactNode } from 'react';

type Props = { children: ReactNode };
type State = { error: Error | null };

/** Last line of defence: a render crash shows a recoverable screen instead of a blank map. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Hearth crashed while rendering', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="overlay" role="alert">
        <div className="join setup">
          <img src="/hearth.svg" alt="" className="join__logo" />
          <h1>Something went wrong</h1>
          <p className="section-note">{this.state.error.message}</p>
          <button className="btn btn--primary" onClick={() => location.reload()}>
            Reload Hearth
          </button>
        </div>
      </div>
    );
  }
}
