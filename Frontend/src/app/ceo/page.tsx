import { requireCeoSession } from "@/lib/gateway";
import { Shell } from "@/features/shared/Shell";
import { TopNav } from "@/features/shared/TopNav";
import { CeoPanelView } from "@/features/ceo-panel/CeoPanelView";

export default async function CeoPage() {
  const { user } = await requireCeoSession();

  return (
    <Shell>
      <TopNav username={user.username} role={user.role} />
      <CeoPanelView currentUsername={user.username} />
    </Shell>
  );
}
