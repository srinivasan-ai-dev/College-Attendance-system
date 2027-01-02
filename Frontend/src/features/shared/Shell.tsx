import { ReactNode } from "react";

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-[#070A12] text-[#F8FAFC] overflow-x-clip relative isolate">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden -z-10"
      >
        <div className="absolute -top-40 -left-24 h-[420px] w-[420px] rounded-full bg-[#7C3AED]/[0.07] blur-[140px]" />
        <div className="absolute top-[20%] -right-28 h-[400px] w-[400px] rounded-full bg-[#3B82F6]/[0.06] blur-[140px]" />
        <div className="absolute -bottom-36 left-[25%] h-[360px] w-[360px] rounded-full bg-[#06B6D4]/[0.05] blur-[120px]" />
        <div className="absolute inset-x-0 top-0 h-px bg-white/[0.06]" />
      </div>
      {children}
    </div>
  );
}
