import {demoBusinessScope} from "@/lib/demo-business";
import { Inbox, LogOut, BookOpenText, ChartNoAxesCombined, CircleUserRound } from "lucide-react";
import { BottomNav } from "@/components/bottom-nav";
import Link from "next/link";
import type { ReactNode } from "react";
import { AutoRefresh } from "@/components/auto-refresh";
import type { SessionUser } from "@/lib/auth";

import { BusinessLogo } from "@/components/business-logo";
import {businessPresentation,LEGACY_DEMO_SCOPE,type DemoBusinessPresentation} from '@/lib/demo-business';
import { WorkspaceMenu } from "@/components/workspace-menu";
import { isGuestEmail, guestAccessEnabled } from "@/lib/guest-policy";
import {DemoViewSwitch} from '@/components/demo-view-switch';
import {ServiceStatusLink} from '@/components/service-status';
import {DemoQueuePump} from '@/components/demo-queue-pump';
import {requestDrivenDemoProcessing,protectedDemoDeployment} from '@/lib/deployment-profile';

type ClientSection = "knowledge" | "inbox" | "assistant" | "analytics";
type ClientSidebarItem = { href: string; label: string; shortLabel?: string; section: ClientSection; icon: typeof Inbox };
const clientSidebarItems: ClientSidebarItem[] = [
  { href: "/client/inbox", label: "Inbox", section: "inbox", icon: Inbox },
  { href: "/client/knowledge", label: "Business Knowledge", shortLabel: "Knowledge", section: "knowledge", icon: BookOpenText },
  { href: "/client/analytics", label: "Insights", section: "analytics", icon: ChartNoAxesCombined },
];

export function AppShell({ user, children, clientActive = "inbox", workspaceName,workspaceProfile }: {
  user: SessionUser; children: ReactNode; active: "client";
  clientActive?: ClientSection; workspaceName?: string;workspaceProfile?:Record<string,unknown>;
}) {
  if (user.role !== "client") throw new Error("The business workspace requires a business account.");
  const isDemo = user.clientId === demoBusinessScope().clientId;
  const business=businessPresentation({name:workspaceName??'Client workspace',business_profile:workspaceProfile});
  const displayName=business.name;
  const branded=isDemo||workspaceProfile?.demoSeed===LEGACY_DEMO_SCOPE.seed||workspaceProfile?.demoBusiness!==undefined;
  // Guests have a placeholder address; show their name instead.
  const shownEmail = isGuestEmail(user.email) ? `${user.name} (guest reviewer)` : user.email;
  return <>
    <AutoRefresh/>
    {isDemo&&requestDrivenDemoProcessing()&&<DemoQueuePump/>}
    <a href="#main-content" className="skip-link">Skip to main content</a>
    <div className="min-h-screen bg-background text-foreground lg:flex">
      <ClientSidebar active={clientActive} email={shownEmail} workspaceName={displayName} business={business} branded={branded}/>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 border-b border-line bg-panel/95 backdrop-blur lg:hidden">
          <div className="flex items-center gap-3 px-4 py-2">
            {branded ? <BusinessLogo name={displayName} logoPath={business.logoPath}/> : <span className="text-sm font-semibold">Pronto</span>}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{displayName}</span>
              <span className="block truncate text-xs text-muted">{shownEmail}</span>
            </span>
            <form action="/api/auth/logout" method="post">
              <button className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-link" title="Log out" aria-label="Log out">
                <LogOut size={18} aria-hidden="true"/>
              </button>
            </form>
          </div>
        </header>
        <main id="main-content" className="mx-auto w-full max-w-[1440px] px-4 pt-5 pb-bottom-nav sm:px-6 lg:px-8 lg:py-6">
          {isDemo && guestAccessEnabled() && <div className="mb-4 flex flex-wrap justify-end gap-2"><ServiceStatusLink/><DemoViewSwitch/></div>}
          {!isDemo && branded && protectedDemoDeployment() && <div role="status" className="mb-4 rounded-md border border-line bg-panel p-3 text-sm text-muted">This is a saved business workspace. Its history is retained; customer replies are paused while another demo business is active. Sign out and enter the demo again to use the active business.</div>}
          {children}
        </main>
      </div>
    </div>
    <ClientBottomNav active={clientActive} email={shownEmail} workspaceName={displayName}/>
  </>;
}

function ClientSidebar({
  active,
  email,
  workspaceName,
  business,branded,
}: {
  active: ClientSection;
  email: string;
  workspaceName: string;
  business:DemoBusinessPresentation;branded:boolean;
}) {
  const initials = workspaceName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");

  return (
    <aside className="sticky top-0 hidden h-screen w-[18rem] shrink-0 flex-col border-r border-sidebar-line bg-sidebar text-sidebar-foreground lg:flex">
      <div className="flex items-center gap-2 px-4 py-4">
        <WorkspaceMenu name={workspaceName} email={email}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left text-base font-medium hover:bg-sidebar-active">
          {branded ? <BusinessLogo name={workspaceName} logoPath={business.logoPath}/> : <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white text-xs font-bold text-sidebar">
            {initials || "P"}
          </span>}
          <span className="truncate">{workspaceName}</span>
        </WorkspaceMenu>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 pb-3 text-base">
        <div>
          <div className="mb-2 flex items-center justify-between px-2 text-sm font-medium text-sidebar-muted">
            <span>Workspace</span>
          </div>
          <div className="space-y-1">
            {clientSidebarItems.map((item) => {
              const Icon = item.icon;
              const isActive = (active === "assistant" ? "knowledge" : active) === item.section;

              return (
                <Link
                  key={item.section}
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={`flex h-9 items-center gap-2 rounded-md px-2 font-medium ${
                    isActive
                      ? "bg-sidebar-active text-sidebar-foreground"
                      : "text-sidebar-muted hover:bg-sidebar-active hover:text-sidebar-foreground"
                  }`}
                >
                  <Icon size={16} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      </nav>

      <div className="border-t border-sidebar-line p-3">
        <p className="truncate px-2 pb-2 text-xs text-sidebar-muted">{email}</p>
        <form action="/api/auth/logout" method="post">
          <button
            className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-sm text-sidebar-muted hover:bg-sidebar-active hover:text-sidebar-foreground"
            title="Log out"
          >
            <LogOut size={15} aria-hidden="true" />
            Log out
          </button>
        </form>
      </div>
    </aside>
  );
}

function ClientBottomNav({ active, email, workspaceName }: { active: ClientSection; email: string; workspaceName: string }) {
  const current = active === "assistant" ? "knowledge" : active;
  return (
    <BottomNav
      label="Workspace"
      className="lg:hidden"
      items={clientSidebarItems.map((item) => {
        const Icon = item.icon;
        return {
          key: item.section,
          href: item.href,
          label: item.shortLabel ?? item.label,
          ariaLabel: item.shortLabel ? item.label : undefined,
          icon: <Icon size={22} />,
          active: current === item.section,
        };
      })}
      extra={
        <WorkspaceMenu name={workspaceName} email={email} chevron={false} label="Account, workspace and usage" className="bottom-nav-item">
          <span className="bottom-nav-icon" aria-hidden="true"><CircleUserRound size={22}/></span>
          <span className="bottom-nav-label">Account</span>
        </WorkspaceMenu>
      }
    />
  );
}
