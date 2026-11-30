import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Moon, Sun } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useLab, type LabStatus, type Workspace } from "../state/LabContext";
import { useTheme } from "../state/ThemeContext";

function statusToneClass(kind: LabStatus["kind"]): string {
  switch (kind) {
    case "ready":
      return "bg-[var(--green-3)] text-[var(--green-11)] shadow-[var(--shadow-badge)]";
    case "no-nav":
    case "search-down":
    case "bad-range":
      return "bg-[var(--red-3)] text-[var(--red-11)] shadow-[var(--shadow-badge)]";
    case "cached-nav":
    case "insights-down":
      return "bg-[var(--amber-3)] text-[var(--amber-11)] shadow-[var(--shadow-badge)]";
    default:
      return "bg-[var(--control-bg)] text-[var(--ink-11)] shadow-[var(--shadow-button)]";
  }
}

export function statusLabel(status: LabStatus): string {
  switch (status.kind) {
    case "ready":
      return "LIVE";
    case "idle":
      return "SETUP";
    case "cached-nav":
      return status.detail ? `SAVED NAV ${status.detail}` : "SAVED NAV";
    case "no-nav":
      return "BLACKOUT";
    case "bad-range":
      return "Check dates";
    case "search-busy":
      return "Search busy…";
    case "search-down":
      return "Search unavailable";
    case "insights-down":
      return "Insights unavailable";
  }
}

function todayLabel(): string {
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date());
}

const WORKSPACES: { id: Workspace; label: string }[] = [
  { id: "compare", label: "Compare" },
  { id: "portfolio", label: "Portfolio" },
  { id: "baskets", label: "Baskets" },
  { id: "insights", label: "Insights" },
];

export function AppHeader() {
  const { status, insightsStatus, workspace, setWorkspace } = useLab();
  const { theme, toggleTheme } = useTheme();
  const banner =
    status.kind === "insights-down" ? { kind: "ready" as const } : status;

  const onNavKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
    );
    const current = buttons.indexOf(event.target as HTMLButtonElement);
    if (current === -1) return;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = (current + 1) % buttons.length;
        break;
      case "ArrowLeft":
        next = (current - 1 + buttons.length) % buttons.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = buttons.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    buttons[next]!.focus();
    setWorkspace(WORKSPACES[next]!.id);
  };

  return (
    <header className="app-header surface-panel">
      <a className="skip-link" href="#top">
        Skip to content
      </a>
      <div className="masthead">
        <span className="brand-mark" data-mark="ring" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path
              fillRule="evenodd"
              d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 5.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z"
            />
          </svg>
        </span>
        <h1>Basket Lab</h1>
        <p className="masthead-date">{todayLabel()}</p>
      </div>
      <nav
        className="app-nav tactile-segmented"
        aria-label="Workspace"
        onKeyDown={onNavKeyDown}
      >
        {WORKSPACES.map((item) => {
          const active = workspace === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className="tactile-segmented-item"
              aria-current={active ? "page" : undefined}
              onClick={() => setWorkspace(item.id)}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
      <div className="app-header-meta">
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          className="theme-toggle"
          aria-pressed={theme === "dark"}
          aria-label="Night edition"
          onClick={toggleTheme}
        >
          {theme === "dark" ? (
            <Sun aria-hidden="true" />
          ) : (
            <Moon aria-hidden="true" />
          )}
        </Button>
        <Badge
          variant="default"
          className={`status-plate ${statusToneClass(banner.kind)}`}
          data-kind={banner.kind}
        >
          {banner.kind === "ready" ? (
            <span className="status-dot is-live" aria-hidden="true" />
          ) : banner.kind === "no-nav" || banner.kind === "search-down" ? (
            <span className="status-dot" aria-hidden="true" />
          ) : null}
          {statusLabel(banner)}
        </Badge>
        {insightsStatus.kind === "insights-down" ? (
          <Badge
            variant="default"
            className={`status-plate ${statusToneClass("insights-down")} [@media(max-width:800px)]:hidden`}
            data-kind="insights-down"
          >
            {statusLabel(insightsStatus)}
          </Badge>
        ) : null}
      </div>
    </header>
  );
}
