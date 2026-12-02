import { useEffect } from "react";
import { useWorkbenchStore } from "../stores/useWorkbenchStore";

function clamp(v: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, Math.round(v)));
}

export function usePanelResize() {
	const sidebarWidth = useWorkbenchStore((s) => s.sidebarWidth);
	const jianWidth = useWorkbenchStore((s) => s.jianWidth);
	const previewWidth = useWorkbenchStore((s) => s.previewWidth);
	const opsWidth = useWorkbenchStore((s) => s.opsWidth);
	const setSidebarWidth = useWorkbenchStore((s) => s.setSidebarWidth);
	const setJianWidth = useWorkbenchStore((s) => s.setJianWidth);
	const setPreviewWidth = useWorkbenchStore((s) => s.setPreviewWidth);
	const setOpsWidth = useWorkbenchStore((s) => s.setOpsWidth);

	useEffect(() => {
		document.documentElement.style.setProperty("--sidebar-width", `${sidebarWidth}px`);
	}, [sidebarWidth]);

	useEffect(() => {
		document.documentElement.style.setProperty("--jian-sidebar-width", `${jianWidth}px`);
	}, [jianWidth]);

	useEffect(() => {
		document.documentElement.style.setProperty("--preview-panel-width", `${previewWidth}px`);
	}, [previewWidth]);

	useEffect(() => {
		document.documentElement.style.setProperty("--ops-panel-width", `${opsWidth}px`);
	}, [opsWidth]);

	function startResize(
		target: "sidebar" | "preview" | "jian" | "ops",
		e: React.MouseEvent<HTMLDivElement>,
	) {
		e.preventDefault();
		const startX = e.clientX;
		const startWidth =
			target === "sidebar"
				? sidebarWidth
				: target === "preview"
					? previewWidth
					: target === "ops"
						? opsWidth
						: jianWidth;
		const handleEl = e.currentTarget;
		handleEl.classList.add("active");
		document.body.classList.add("resizing");

		const onMove = (ev: MouseEvent) => {
			const dx = ev.clientX - startX;
			const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
			if (target === "sidebar") {
				setSidebarWidth(clamp(startWidth + dx, 190, Math.min(340, vw - 640)));
			} else if (target === "preview") {
				setPreviewWidth(clamp(startWidth - dx, 340, Math.max(340, Math.min(720, vw - 560))));
			} else if (target === "ops") {
				setOpsWidth(clamp(startWidth - dx, 400, Math.max(400, Math.min(960, vw - 500))));
			} else {
				setJianWidth(clamp(startWidth - dx, 240, Math.min(420, vw - 640)));
			}
		};

		const onUp = () => {
			handleEl.classList.remove("active");
			document.body.classList.remove("resizing");
			window.removeEventListener("mousemove", onMove);
			window.removeEventListener("mouseup", onUp);
		};

		window.addEventListener("mousemove", onMove);
		window.addEventListener("mouseup", onUp);
	}

	return { startResize };
}
