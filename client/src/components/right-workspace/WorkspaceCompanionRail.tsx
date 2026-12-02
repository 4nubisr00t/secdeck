import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import { RightWorkspacePanel } from "./RightWorkspacePanel";

interface WorkspaceCompanionRailProps {
	onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void;
}

export function WorkspaceCompanionRail({ onStartResize }: WorkspaceCompanionRailProps) {
	const jianOpen = useWorkbenchStore((s) => s.jianOpen);

	return (
		<aside className={`jian-sidebar${jianOpen ? "" : " collapsed"}`} id="jianSidebar">
			<div className="resize-handle resize-handle-left" onMouseDown={onStartResize} />
			<div className="jian-sidebar-inner">
				<RightWorkspacePanel />
			</div>
		</aside>
	);
}
