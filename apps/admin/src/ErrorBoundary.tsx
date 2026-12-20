import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * Keeps one broken part of a screen from blanking the whole panel: the rest
 * stays usable and the user gets a message and a retry. `compact` is for a card
 * inside a screen, the default for a whole section.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; compact?: boolean }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('admin: a part of the screen failed', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className={this.props.compact ? 'card' : 'card stack'} role="alert">
        <p className="title">Bu qism ochilmadi</p>
        <p className="muted small">Sahifani yangilab ko‘ring. Takrorlansa, administratorga xabar bering.</p>
        <button className="button" onClick={() => this.setState({ failed: false })}>
          Qayta urinish
        </button>
      </section>
    );
  }
}
