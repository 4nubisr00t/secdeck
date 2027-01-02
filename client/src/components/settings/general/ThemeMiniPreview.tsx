export function ThemeMiniPreview({ theme, label }: { theme: "dark" | "light"; label: string }) {
	const isDark = theme === "dark";
	const p = isDark
		? {
				bg: "#090c15",
				surface: "#0f1422",
				elevated: "#151c2f",
				border: "rgba(216, 224, 248, 0.14)",
				gold: "#e5c98b",
				celadon: "#79c8b4",
				muted: "#6b7796",
				text: "#c8d1e6",
				glow: "radial-gradient(circle, rgba(229, 201, 139, 0.24), transparent 72%)",
				shadow: "0 10px 24px rgba(0, 0, 0, 0.38)",
			}
		: {
				bg: "#f5efe1",
				surface: "#efe7d6",
				elevated: "#faf6ec",
				border: "rgba(74, 58, 34, 0.18)",
				gold: "#9a6c27",
				celadon: "#2f7a66",
				muted: "#87765c",
				text: "#3a2e1d",
				glow: "radial-gradient(circle, rgba(206, 152, 64, 0.26), transparent 72%)",
				shadow: "0 10px 20px rgba(80, 62, 34, 0.12)",
			};

	return (
		<div
			aria-hidden="true"
			className="pointer-events-none relative flex h-[104px] flex-col overflow-hidden rounded-[10px]"
			style={{ border: `1px solid ${p.border}`, background: p.bg, boxShadow: p.shadow }}
		>
			<span className="pointer-events-none absolute -top-9 -right-3 h-[88px] w-[132px] rounded-full" style={{ background: p.glow }} />
			<div className="relative z-[1] flex h-[22px] items-center gap-1.5 px-2" style={{ borderBottom: `1px solid ${p.border}`, background: p.elevated }}>
				<span className="inline-flex gap-[3px]">
					<span className="h-[5px] w-[5px] rounded-full" style={{ background: p.gold }} />
					<span className="h-[5px] w-[5px] rounded-full opacity-85" style={{ background: p.celadon }} />
					<span className="h-[5px] w-[5px] rounded-full opacity-50" style={{ background: p.muted }} />
				</span>
				<span className="h-1 w-11 rounded-full opacity-35" style={{ background: p.muted }} />
				<span className="ml-auto inline-flex items-center gap-[3px]">
					<span className="h-1 w-3.5 rounded-full opacity-30" style={{ background: p.muted }} />
					<span className="h-[5px] w-[5px] rounded-full opacity-85" style={{ background: p.gold }} />
				</span>
			</div>
			<div className="relative z-[1] grid min-h-0 flex-1 grid-cols-[46px_minmax(0,1fr)]">
				<div className="flex flex-col gap-1.5 px-[7px] py-2" style={{ borderRight: `1px solid ${p.border}`, background: p.surface }}>
					<span className="h-1 w-6 rounded-full" style={{ background: p.gold }} />
					<span className="h-[3px] w-7 rounded-full opacity-55" style={{ background: p.muted }} />
					<span className="h-[3px] w-5 rounded-full opacity-35" style={{ background: p.muted }} />
					<span className="h-[3px] w-6 rounded-full opacity-35" style={{ background: p.muted }} />
					<span className="mt-auto h-[3px] w-4 rounded-full opacity-25" style={{ background: p.muted }} />
				</div>
				<div className="flex min-w-0 flex-col gap-1.5 px-[9px] py-2" style={{ background: p.bg }}>
					<div className="flex items-center justify-between gap-1.5">
						<span className="h-1.5 w-[48%] rounded-full opacity-70" style={{ background: p.text }} />
						<span
							className="inline-flex items-center whitespace-nowrap rounded-full px-1.5 py-px text-[7px] font-semibold tracking-wider"
							style={{ border: `1px solid ${p.border}`, background: p.elevated, color: p.gold }}
						>
							{label}
						</span>
					</div>
					<div className="flex min-h-0 flex-1 flex-col gap-1 rounded-md px-[7px] py-1.5" style={{ border: `1px solid ${p.border}`, background: p.surface }}>
						<span className="h-[3px] w-[76%] rounded-full opacity-85" style={{ background: p.gold }} />
						<span className="ml-1.5 h-[3px] w-[58%] rounded-full opacity-80" style={{ background: p.celadon }} />
						<span className="ml-1.5 h-[3px] w-[64%] rounded-full opacity-45" style={{ background: p.muted }} />
						<span className="ml-1.5 h-[3px] w-[44%] rounded-full opacity-60" style={{ background: p.text }} />
					</div>
					<div className="flex items-center gap-1">
						<span className="h-[5px] w-[38%] rounded-full opacity-85" style={{ background: p.gold }} />
						<span className="h-[5px] w-[20%] rounded-full" style={{ border: `1px solid ${p.border}` }} />
					</div>
				</div>
			</div>
		</div>
	);
}
