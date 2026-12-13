"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { BrandLogo } from "@/components/BrandLogo";

type NavUser = {
  name: string;
  role: string;
  userType: string;
  businessName?: string;
};

type SessionCtx = {
  user: NavUser | null;
  loading: boolean;
  refresh: () => void;
  /** Apply the user from a login/register response immediately — no full reload. */
  adopt: (user: NavUser) => void;
  clear: () => void;
};

const SessionContext = createContext<SessionCtx>({
  user: null,
  loading: true,
  refresh: () => {},
  adopt: () => {},
  clear: () => {},
});

/** Shared session — avoids /api/auth/me on every page navigation. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<NavUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(() => {
    fetch("/api/auth/me", { credentials: "include" })
      .then((r) => r.json())
      .then((d) => {
        if (d.ok && d.user) setUser(d.user);
        else setUser(null);
      })
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const clear = useCallback(() => setUser(null), []);
  const adopt = useCallback((next: NavUser) => {
    setUser(next);
    setLoading(false);
  }, []);

  const value = useMemo(
    () => ({ user, loading, refresh, adopt, clear }),
    [user, loading, refresh, adopt, clear]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSessionUser() {
  return useContext(SessionContext);
}

type NavItem = { href: string; label: string; hint: string };
type NavMenu = { id: string; label: string; href: string; items: NavItem[] };

const OWNER_MENUS: NavMenu[] = [
  {
    id: "home",
    label: "Home",
    href: "/dashboard",
    items: [{ href: "/dashboard", label: "Dashboard", hint: "Sales, dues, and what to do today" }],
  },
  {
    id: "sales",
    label: "Sales",
    href: "/invoices/manual",
    items: [
      { href: "/invoices/manual", label: "New bill", hint: "Pick a shop item and set the quantity" },
      { href: "/invoices", label: "All invoices", hint: "Search, reprint, and mark money received" },
      { href: "/documents?tab=quotes", label: "Quotes", hint: "A price offer. Stock does not move." },
      { href: "/documents?tab=challans", label: "Delivery challans", hint: "Goods that leave before the bill" },
      { href: "/time", label: "Time tracking", hint: "Log hours, then bill the work" },
      { href: "/recurring", label: "Repeat bills", hint: "The same bill on a schedule" },
      { href: "/smart-invoice", label: "Bill design", hint: "Your letterhead, same on print" },
    ],
  },
  {
    id: "shop",
    label: "Shop",
    href: "/products",
    items: [
      { href: "/products", label: "Items and stock", hint: "Price per 1 kg, 1 L, or 1 pc" },
      { href: "/inventory?tab=bills", label: "Purchase bills", hint: "Saving the bill adds stock and what you owe" },
      { href: "/inventory?tab=stock", label: "Godowns and counts", hint: "Move stock, damage, and the history" },
      { href: "/inventory?tab=returns", label: "Sales returns", hint: "Returned goods go back on the shelf" },
      { href: "/customers", label: "Customers", hint: "Names that fill the next bill" },
    ],
  },
  {
    id: "money",
    label: "Money",
    href: "/collections",
    items: [
      { href: "/collections", label: "Collections", hint: "Who still owes you" },
      { href: "/payments", label: "Payments received", hint: "Which bank the money went into" },
      { href: "/books", label: "Books", hint: "Sales, what the goods cost, and what you owe suppliers" },
      { href: "/reports", label: "Reports", hint: "Sales, dues, GST, and unbilled time" },
      { href: "/events", label: "All events", hint: "What changed, and who did it" },
    ],
  },
  {
    id: "gst",
    label: "GST",
    href: "/compliance",
    items: [{ href: "/compliance", label: "GST, e-invoice and e-way", hint: "What is ready to file" }],
  },
  {
    id: "business",
    label: "Business",
    href: "/settings",
    items: [
      { href: "/grow", label: "Grow", hint: "Ideas from the bills you already made" },
      { href: "/settings", label: "Settings", hint: "Business name, GSTIN, and profile" },
    ],
  },
];

const STAFF_MENUS: NavMenu[] = [
  {
    id: "sales",
    label: "Sales",
    href: "/invoices/manual",
    items: [
      { href: "/invoices/manual", label: "New bill", hint: "Pick a shop item and set the quantity" },
      { href: "/invoices", label: "All invoices", hint: "Search and reprint" },
    ],
  },
];

function linkActive(pathname: string, href: string, search = "") {
  const [path, query] = href.split("?");
  if (path === "/documents") {
    const want = new URLSearchParams(query || "").get("tab") || "quotes";
    const current = new URLSearchParams(search).get("tab") || "quotes";
    return pathname === "/documents" && current === want;
  }
  if (path === "/dashboard") return pathname === "/dashboard";
  if (path === "/invoices") return pathname === "/invoices" || /^\/invoices\/[^/]+$/.test(pathname);
  if (path === "/invoices/manual") return pathname.startsWith("/invoices/manual");
  return pathname === path || pathname.startsWith(path + "/");
}

function menuActive(pathname: string, menu: NavMenu, search = "") {
  return menu.items.some((item) => linkActive(pathname, item.href, search));
}

function DesktopMenu({
  menu,
  pathname,
  search,
  dark,
}: {
  menu: NavMenu;
  pathname: string;
  search: string;
  dark: boolean;
}) {
  const [open, setOpen] = useState(false);
  const active = menuActive(pathname, menu, search);
  return (
    <div
      className="relative"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <Link
        href={menu.href}
        aria-expanded={open}
        aria-haspopup="true"
        onFocus={() => setOpen(true)}
        className={`whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] font-semibold transition ${
          active
            ? dark
              ? "bg-white/15 text-white"
              : "bg-[var(--brand-soft)] text-[var(--brand)]"
            : dark
              ? "text-white/75 hover:bg-white/10 hover:text-white"
              : "text-[var(--ink)] hover:bg-[var(--bg)]"
        }`}
      >
        {menu.label}
      </Link>
      {open && (
        <div className="absolute left-0 top-full z-50 w-72 pt-2">
          <div className="rounded-xl border border-[var(--line)] bg-white py-1.5 text-[var(--ink)] shadow-lg">
            {menu.items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setOpen(false)}
                className={`block px-3 py-2 ${
                  linkActive(pathname, item.href, search) ? "bg-[var(--brand-soft)]" : "hover:bg-[var(--bg)]"
                }`}
              >
                <span className="block text-sm font-semibold">{item.label}</span>
                <span className="block text-[11px] text-[var(--muted)]">{item.hint}</span>
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Suspense boundary required — useSearchParams opts into CSR bailout during static prerender. */
export function SiteHeader({ dark = false }: { dark?: boolean }) {
  const shell = dark
    ? "border-b border-white/10 bg-transparent text-white"
    : "border-b border-[var(--line)] bg-white/90 text-[var(--ink)] backdrop-blur-md";
  return (
    <Suspense
      fallback={
        <header className={`relative z-30 h-14 ${shell}`}>
          <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 md:px-6">
            <BrandLogo href="/" dark={dark} size="sm" />
          </div>
        </header>
      }
    >
      <SiteHeaderInner dark={dark} />
    </Suspense>
  );
}

function SiteHeaderInner({ dark = false }: { dark?: boolean }) {
  const [open, setOpen] = useState(false);
  const { user, clear } = useSessionUser();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const router = useRouter();

  const menus = useMemo(() => {
    if (!user) return [];
    return user.role === "staff" ? STAFF_MENUS : OWNER_MENUS;
  }, [user]);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    clear();
    router.push("/login");
    router.refresh();
  }

  const shell = dark
    ? "border-b border-white/10 bg-transparent text-white"
    : "border-b border-[var(--line)] bg-white/90 text-[var(--ink)] backdrop-blur-md";

  return (
    <header className={`relative z-30 ${shell}`}>
      <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 md:px-6">
        <BrandLogo href={user ? "/dashboard" : "/"} dark={dark} size="sm" />

        <nav className="ml-2 hidden min-w-0 flex-1 items-center gap-0.5 md:flex" aria-label="Primary">
          {menus.map((menu) => (
            <DesktopMenu key={menu.id} menu={menu} pathname={pathname} search={search} dark={dark} />
          ))}
          {!user && (
            <Link
              href="/pricing"
              className={`whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] font-semibold ${
                dark ? "text-white/75 hover:bg-white/10" : "text-[var(--ink)] hover:bg-[var(--bg)]"
              }`}
            >
              Pricing
            </Link>
          )}
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {user ? (
            <>
              <div className="hidden max-w-[160px] truncate text-right lg:block">
                <p className="truncate text-xs font-semibold leading-tight">
                  {user.businessName || user.name}
                </p>
                <p className="truncate text-[10px] capitalize text-[var(--muted)]">{user.role}</p>
              </div>
              <button
                type="button"
                onClick={logout}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                  dark ? "bg-white text-[var(--deep)]" : "border border-[var(--line)] bg-white"
                }`}
              >
                Log out
              </button>
            </>
          ) : (
            <Link
              href="/login"
              className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                dark ? "bg-white text-[var(--deep)]" : "bg-[var(--brand)] text-white"
              }`}
            >
              Sign in
            </Link>
          )}
          <button
            type="button"
            className={`inline-flex h-9 w-9 items-center justify-center rounded-lg md:hidden ${
              dark ? "bg-white/10" : "border border-[var(--line)] bg-white"
            }`}
            aria-label="Menu"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            ☰
          </button>
        </div>
      </div>

      {open && (
        <nav
          className="mx-auto flex max-w-7xl flex-col gap-0.5 px-4 pb-3 text-sm md:hidden"
        >
          {!user && (
            <Link href="/pricing" onClick={() => setOpen(false)} className="rounded-xl px-3 py-2.5">
              Pricing
            </Link>
          )}
          {menus.map((menu) => (
            <div key={menu.id} className="py-1">
              <p className={`px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide ${dark ? "text-white/50" : "text-[var(--muted)]"}`}>
                {menu.label}
              </p>
              {menu.items.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setOpen(false)}
                  className={`block rounded-xl px-3 py-2 ${
                    linkActive(pathname, item.href, search)
                      ? dark
                        ? "bg-white/15"
                        : "bg-[var(--brand-soft)] font-semibold text-[var(--brand)]"
                      : dark
                        ? "hover:bg-white/10"
                        : "hover:bg-[var(--bg)]"
                  }`}
                >
                  {item.label}
                </Link>
              ))}
            </div>
          ))}
        </nav>
      )}
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-[var(--line)] bg-white px-5 py-10 md:px-8">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 md:flex-row md:justify-between">
        <div>
          <BrandLogo href="/" size="lg" />
          <p className="mt-3 max-w-sm text-sm text-[var(--muted)]">
            Premium GST invoicing — your letterhead, fast billing, collections that chase, GSTR-ready.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-8 text-sm sm:grid-cols-2">
          <div className="space-y-2">
            <p className="font-semibold">Product</p>
            <Link href="/invoices/manual" className="block text-[var(--muted)] hover:text-[var(--brand)]">
              Quick bill
            </Link>
            <Link href="/smart-invoice" className="block text-[var(--muted)] hover:text-[var(--brand)]">
              Smart invoice
            </Link>
            <Link href="/collections" className="block text-[var(--muted)] hover:text-[var(--brand)]">
              Collections
            </Link>
            <Link href="/pricing" className="block text-[var(--muted)] hover:text-[var(--brand)]">
              Pricing
            </Link>
          </div>
          <div className="space-y-2">
            <p className="font-semibold">Note</p>
            <p className="text-[var(--muted)]">Production Postgres</p>
            <p className="text-[var(--muted)]">Not tax advice</p>
          </div>
        </div>
      </div>
      <p className="mx-auto mt-8 max-w-6xl text-xs text-[var(--muted)]">
        © {new Date().getFullYear()} Quill.
      </p>
    </footer>
  );
}

export function AppShell({
  children,
  title,
  subtitle,
  wide,
}: {
  children: React.ReactNode;
  title: string;
  subtitle?: string;
  /** Full-width workspace (editors): no page heading, content uses the whole screen */
  wide?: boolean;
}) {
  if (wide) {
    return (
      <div className="flex min-h-full flex-col">
        <SiteHeader />
        <main className="mx-auto w-full max-w-[1800px] flex-1 px-3 py-3 md:px-5">
          <h1 className="sr-only">{title}</h1>
          {children}
        </main>
      </div>
    );
  }
  return (
    <div className="flex min-h-full flex-col">
      <SiteHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-8 md:px-8">
        <h1 className="font-display text-3xl font-semibold tracking-tight md:text-4xl">{title}</h1>
        {subtitle && <p className="mt-2 max-w-2xl text-[var(--muted)]">{subtitle}</p>}
        <div className="mt-8">{children}</div>
      </main>
      <SiteFooter />
    </div>
  );
}
