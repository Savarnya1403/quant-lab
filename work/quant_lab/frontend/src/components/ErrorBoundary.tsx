import { Component, type ReactNode } from "react";

/** Keeps a crash inside one module from blanking the whole app. Resets when `resetKey` changes. */
export default class ErrorBoundary extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }
  componentDidCatch(error: Error) {
    console.error("[quant-lab] module crashed:", error);
  }
  render() {
    if (this.state.error) {
      return (
        <div className="ql-view">
          <div />
          <div style={{ padding: 16 }}>
            <div className="ql-errbox">This module hit an error: {this.state.error.message}</div>
            <button className="ql-b ql-b--ghost" style={{ marginTop: 10 }} onClick={() => this.setState({ error: null })}>Retry</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
