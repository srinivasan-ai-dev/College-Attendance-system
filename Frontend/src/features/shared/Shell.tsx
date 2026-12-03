import { ReactNode } from "react";

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-[#FAFAFA] text-[#09090B] overflow-x-hidden">
      {children}
    </div>
  );
}
