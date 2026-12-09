export default function Loading() {
  return (
    <div className="min-h-screen bg-[#FAFAFA]">
      <div className="h-14 border-b border-[#E5E7EB] bg-[#FFFFFF]/95" />
      <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 space-y-5">
        <div className="flex items-center justify-between">
          <div className="space-y-2">
            <div className="h-6 w-56 rounded-lg bg-[#E5E7EB]/80 animate-pulse" />
            <div className="h-3.5 w-80 rounded-md bg-[#E5E7EB]/60 animate-pulse" />
          </div>
          <div className="h-9 w-28 rounded-lg bg-[#E5E7EB]/70 animate-pulse" />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-24 rounded-xl border border-[#E5E7EB] bg-white p-4 animate-pulse"
            />
          ))}
        </div>
        <div className="h-72 rounded-xl border border-[#E5E7EB] bg-white animate-pulse" />
      </main>
    </div>
  );
}
