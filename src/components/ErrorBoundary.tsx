import { Component, type ErrorInfo, type ReactNode } from "react";
import { RotateCcw, TriangleAlert } from "lucide-react";

interface Props {
  children: ReactNode;
  variant?: "page" | "panel" | "card";
  title?: string;
  resetKey?: string | number | null;
}

interface State {
  error: Error | null;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[bookdesk ErrorBoundary]", error, info.componentStack);
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private retry = () => {
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const variant = this.props.variant ?? "panel";
    const title = this.props.title ?? "界面显示遇到问题";
    return (
      <div className={`error-boundary is-${variant} nodrag`} role="alert">
        <div className="error-boundary-box">
          <TriangleAlert size={variant === "card" ? 18 : 22} />
          <h3>{title}</h3>
          <p className="error-boundary-msg">{error.message || "发生未知错误"}</p>
          <button type="button" className="text-button" onClick={this.retry}>
            <RotateCcw size={13} />
            重试
          </button>
        </div>
      </div>
    );
  }
}
