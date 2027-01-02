import { ReactNode } from "react";

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-[#0B1120] text-[#F8FAFC] overflow-x-clip relative isolate">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden -z-10"
      >
        <div className="absolute -top-40 -left-24 h-[420px] w-[420px] rounded-full bg-[#8B5CF6]/[0.14] blur-[140px]" />
        <div className="absolute top-[20%] -right-28 h-[400px] w-[400px] rounded-full bg-[#38BDF8]/[0.12] blur-[140px]" />
        <div className="absolute -bottom-36 left-[25%] h-[360px] w-[360px] rounded-full bg-[#34D399]/[0.08] blur-[130px]" />
        <div className="absolute inset-x-0 top-0 h-px bg-white/[0.1]" />
      </div>
      {children}
    </div>
  );
}
