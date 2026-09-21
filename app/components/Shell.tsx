"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "./WorkspaceProvider";
import { Icon } from "./ui";

const navigation = [
  { href: "/", label: "Overview", icon: "grid" },
  { href: "/fact-check", label: "Fact Checker", icon: "check" },
  { href: "/rewind", label: "Rewind", icon: "rewind" },
  { href: "/claims", label: "Claim library", icon: "book" },
  { href: "/review", label: "Review queue", icon: "edit" },
  { href: "/activity", label: "Activity", icon: "activity" },
];
export function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname(),
    [menu, setMenu] = useState(false);
  const [mobile, setMobile] = useState(false);
  const drawer = useRef<HTMLElement>(null),
    opener = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const { drafts, active, status, storageError } = useWorkspace();
  const label =
    navigation.find((n) => n.href === pathname)?.label ??
    (pathname.startsWith("/connections") ? "Connections" : "Report");
  const count = drafts.filter((d) => d.status === "draft").length;
  useEffect(() => {
    const query = window.matchMedia("(max-width: 760px)");
    const update = () => {
      setMobile(query.matches);
      if (!query.matches) setMenu(false);
    };
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    document.title = `${label} · Geo Verification`;
  }, [label]);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        search.current?.focus();
      }
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, []);
  useEffect(() => {
    if (!mobile || !menu) return;
    drawer.current?.querySelector<HTMLElement>("a, button")?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(false);
        requestAnimationFrame(() => opener.current?.focus());
      }
      if (event.key !== "Tab") return;
      const links = drawer.current?.querySelectorAll<HTMLElement>(
        "a[href], button:not([disabled])",
      );
      if (!links?.length) return;
      const first = links[0],
        last = links[links.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", keyboard);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", keyboard);
    };
  }, [mobile, menu]);
  return (
    <div className="app-frame">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      {menu && (
        <button
          className="nav-scrim"
          aria-label="Close navigation"
          onClick={() => setMenu(false)}
        />
      )}
      <aside
        ref={drawer}
        className={`sidebar ${menu ? "sidebar-open" : ""}`}
        inert={mobile && !menu}
        role={mobile && menu ? "dialog" : undefined}
        aria-modal={mobile && menu ? true : undefined}
        aria-label="Workspace navigation"
      >
        <button
          className="icon-button mobile-menu drawer-close"
          aria-label="Close navigation menu"
          onClick={() => {
            setMenu(false);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        >
          <Icon name="close" size={14} />
        </button>
        <Link href="/" className="brand" onClick={() => setMenu(false)}>
          <span className="brand-symbol">
            <Icon name="network" size={23} />
          </span>
          <span>
            Geo Verification
            <span className="brand-sub">Research workspace</span>
          </span>
        </Link>
        <nav aria-label="Main navigation">
          <div className="nav-label">Verify</div>
          {navigation.slice(0, 4).map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`nav-item ${pathname === item.href ? "nav-active" : ""}`}
              aria-current={pathname === item.href ? "page" : undefined}
              onClick={() => setMenu(false)}
            >
              <Icon name={item.icon} size={18} />
              <span>{item.label}</span>
            </Link>
          ))}
          <div className="nav-label">Curate</div>
          {navigation.slice(4).map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`nav-item ${pathname === item.href ? "nav-active" : ""}`}
              aria-current={pathname === item.href ? "page" : undefined}
              onClick={() => setMenu(false)}
            >
              <Icon name={item.icon} size={18} />
              <span>{item.label}</span>
              {item.href === "/review" && count > 0 && (
                <span className="nav-count">{count}</span>
              )}
            </Link>
          ))}
          <div className="nav-label">Workspace</div>
          <Link
            href="/connections"
            className={`nav-item ${pathname === "/connections" ? "nav-active" : ""}`}
            onClick={() => setMenu(false)}
            aria-current={pathname === "/connections" ? "page" : undefined}
          >
            <Icon name="plug" size={18} />
            Connections
          </Link>
        </nav>
        <div className="sidebar-bottom">
          <Link
            href="/connections#access"
            className="access-status"
            onClick={() => setMenu(false)}
          >
            <span
              className={`status-dot ${status?.unlocked ? "" : "dot-muted"}`}
            />
            {status?.unlocked
              ? "Workspace ready"
              : status
                ? "Unlock workspace"
                : "Connecting…"}
          </Link>
          <div className="sidebar-note">
            <span className="workspace-avatar">G</span>
            <span>
              Geo research desk<small>Geo testnet · Human reviewed</small>
            </span>
          </div>
        </div>
      </aside>
      <div className="main-frame" inert={mobile && menu}>
        <div className="topbar">
          <div className="topbar-left">
            <button
              ref={opener}
              className="icon-button mobile-menu"
              aria-label="Open navigation"
              aria-expanded={menu}
              onClick={() => setMenu(true)}
            >
              <Icon name="menu" />
            </button>
            <Link href="/" className="breadcrumb-home">
              Workspace
            </Link>
            <span className="topbar-slash">/</span>
            <strong>{label}</strong>
          </div>
          <div className="topbar-right">
            <form action="/claims" className="topbar-search" role="search">
              <input
                ref={search}
                name="q"
                aria-label="Search the claim library"
                placeholder="Search the claim library"
                maxLength={120}
              />
              <button type="submit" aria-label="Search claims">
                <Icon name="search" size={14} />
              </button>
              <kbd aria-hidden="true">⌘K</kbd>
            </form>
            <Link
              href="/fact-check?new=1"
              className="button primary topbar-new"
            >
              New verification <Icon name="plus" size={14} />
            </Link>
          </div>
        </div>
        {active?.state === "running" && (
          <Link href={`/${active.from}`} className="active-run">
            <span className="spinner" />{" "}
            {active.from === "rewind" ? "Rewind" : "Fact check"} in progress
            <span>
              View progress <Icon name="arrow" size={16} />
            </span>
          </Link>
        )}
        {storageError && (
          <div className="notice notice-error storage-notice" role="alert">
            {storageError}
          </div>
        )}
        <main id="main-content" className="main-content">
          <div key={pathname} className="page-enter">
            {children}
          </div>
        </main>
        <footer className="workspace-footer">
          <span>Geo Verification</span>
          <span>
            Local reports stay in this browser.{" "}
            <Link href="/activity">View activity</Link>
          </span>
        </footer>
      </div>
    </div>
  );
}
