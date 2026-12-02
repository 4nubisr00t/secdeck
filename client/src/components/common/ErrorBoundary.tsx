import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
	region: string;
	resetKeys?: unknown[];
	children: ReactNode;
}

interface State {
	error: Error | null;
	prevResetKeys: unknown[];
}

export class RegionalErrorBoundary extends Component<Props, State> {
	state: State = {
		error: null,
		prevResetKeys: this.props.resetKeys || [],
	};

	static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
		if (props.resetKeys && state.error) {
			const changed = props.resetKeys.some((k, i) => k !== state.prevResetKeys[i]);
			if (changed) {
				return { error: null, prevResetKeys: props.resetKeys };
			}
		}
		if (props.resetKeys) {
			return { prevResetKeys: props.resetKeys };
		}
		return null;
	}

	static getDerivedStateFromError(error: Error): Partial<State> {
		return { error };
	}

	componentDidCatch(error: Error, info: ErrorInfo) {
		console.error("[RegionalErrorBoundary]", this.props.region, error, info.componentStack);
	}

	render() {
		if (this.state.error) {
			return (
				<div className="region-error-card" role="alert">
					<div style={{ fontWeight: 600, fontSize: "13px" }}>
						区域渲染异常：{this.props.region}
					</div>
					<div className="mono-sm" style={{ color: "var(--text-light)" }}>
						{this.state.error.message || "未知组件错误"}
					</div>
					<div>
						<button
							type="button"
							className="btn-secondary"
							onClick={() => this.setState({ error: null })}
						>
							重试渲染
						</button>
					</div>
				</div>
			);
		}
		return this.props.children;
	}
}
