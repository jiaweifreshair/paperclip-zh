import { useState } from "react";
import { Network } from "lucide-react";
import { uiText } from "@/i18n/workbench";
import { useNavigate } from "@/lib/router";
import { useSidebar } from "../../context/SidebarContext";
import { OrganizationModelButton } from "../../components/onboarding/OrganizationModelButton";
import { Button } from "../../components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "../../components/ui/dialog";

// Existing organizations can inspect the registered model without starting
// agent onboarding, which can create a new paused setup record.
export function OrganizationModelMenu({ companyId }: { companyId: string }) {
  const [open, setOpen] = useState(false);
  const { isMobile, setSidebarOpen } = useSidebar();
  const navigate = useNavigate();
  function go(path: string) {
    setOpen(false);
    if (isMobile) setSidebarOpen(false);
    navigate(path);
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" className="zhimai-sidebar-row mx-2 h-auto justify-start gap-2.5 rounded-lg px-2 py-1.5 text-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground has-[>svg]:px-2">
          <Network aria-hidden className="size-4" />
          {uiText("Connect a model")}
        </Button>
      </DialogTrigger>
      {open && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{uiText("Connect a model")}</DialogTitle>
            <DialogDescription>
              {uiText("Your organization manages the API key. Only messages you send in General chat use this connection.")}
            </DialogDescription>
          </DialogHeader>
          <OrganizationModelButton
            companyId={companyId}
            disabled={false}
            onOpen={id => go("/chats/" + encodeURIComponent(id))}
            onConfigure={id => go("/agents/" + encodeURIComponent(id) + "/runtime")}
          />
          <div className="flex justify-end">
            <Button type="button" variant="ghost" onClick={() => go("/dashboard")}>
              {uiText("Skip for now")}
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
