
"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3,
  Bell,
  ChevronRight,
  CircleDollarSign,
  LayoutDashboard,
  LogOut,
  Menu,
  Search,
  Settings,
  ShieldCheck,
  WalletCards,
  X,
  Landmark,
  Users,
  ScrollText,
  PackagePlus,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";

import { kycApi } from "../lib/services";
import { useAuth } from "../context/authContextValue";
import { isKycExemptPath } from "./RouteGuards";
import Chatbot from "./chatbot/Chatbot";

const navigation = [
  { to: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { to: "/markets", label: "Markets", icon: BarChart3 },
  { to: "/trade", label: "Spot trading", icon: CircleDollarSign },
  { to: "/wallet", label: "Wallet", icon: WalletCards },
  { to: "/deposit", label: "Deposit", icon: Landmark },
  { to: "/withdrawal", label: "Withdraw", icon: ChevronRight },
  { to: "/orders", label: "Orders", icon: ScrollText },
  { to: "/kyc", label: "KYC verification", icon: ShieldCheck },
  { to: "/profile", label: "Profile & security", icon: Settings },
];

const adminNavigation = [
  { to: "/admin", label: "Overview", icon: LayoutDashboard },
  { to: "/admin/users", label: "Users", icon: Users },
  { to: "/admin/kyc", label: "KYC review", icon: ShieldCheck },
  { to: "/admin/deposits", label: "Deposits", icon: Landmark },
  { to: "/admin/withdrawals", label: "Withdrawals", icon: ChevronRight },
  { to: "/admin/assets", label: "Assets & pairs", icon: PackagePlus },
  { to: "/admin/audit", label: "Audit logs", icon: ScrollText },
];

export default function Layout({ children }) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const { user, logout } = useAuth();

  const router = useRouter();
  const pathname = usePathname();

  const kyc = useQuery({
    queryKey: ["kyc-status"],
    queryFn: async () => (await kycApi.status()).data.data,
    enabled: Boolean(user) && user.role !== "SUPER_ADMIN",
    staleTime: 0,
  });

  const kycApproved =
    user?.role === "SUPER_ADMIN" ||
    (kyc.data?.kycStatus ?? user?.kycStatus) === "APPROVED";

  const handleLogout = async () => {
    await logout();
    router.replace("/login");
  };

  const items = pathname.startsWith("/admin")
    ? adminNavigation
    : navigation;

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileOpen ? "open" : ""}`}>
        <div
          className="brand"
          onClick={() => router.push("/dashboard")}
          role="button"
        >
          <div className="brand-mark">
            <span>TX</span>
          </div>

          <div>
            <strong>
              Trade<span>X</span>
            </strong>
            <small>Digital exchange</small>
          </div>
        </div>

        <button
          className="icon-button sidebar-close"
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="Close sidebar"
        >
          <X size={18} />
        </button>

        <nav className="side-nav" aria-label="Primary navigation">
          {pathname.startsWith("/admin") && (
            <Link
              className="admin-link"
              href="/dashboard"
            >
              ← Exit admin
            </Link>
          )}

          {items.map((item) => {
            const disabled =
              !kycApproved && !isKycExemptPath(item.to);

            const className =
              item.to === "/dashboard" || item.to === "/admin"
                ? pathname === item.to
                  ? "active"
                  : ""
                : pathname.startsWith(item.to)
                  ? "active"
                  : "";

            return (
              <Link
                key={item.to}
                href={item.to}
                className={`${className}${disabled ? " nav-disabled" : ""}`}
                aria-disabled={disabled || undefined}
                aria-label={
                  disabled
                    ? `${item.label}. Complete KYC to unlock.`
                    : undefined
                }
                tabIndex={disabled ? -1 : undefined}
                title={disabled ? "Complete KYC to unlock" : undefined}
                onClick={(event) => {
                  if (disabled) {
                    event.preventDefault();
                    return;
                  }

                  setMobileOpen(false);
                }}
              >
                <item.icon size={18} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="sidebar-account">
          <div className="avatar">
            {(user?.username || "TX").slice(0, 2).toUpperCase()}
          </div>

          <div className="sidebar-account-copy">
            <strong>{user?.username || "Account"}</strong>
            <span>{user?.role || "USER"}</span>
          </div>

          <button
            className="icon-button"
            type="button"
            onClick={handleLogout}
            aria-label="Log out"
          >
            <LogOut size={17} />
          </button>
        </div>
      </aside>

      {mobileOpen && (
        <button
          className="sidebar-backdrop"
          aria-label="Close menu"
          onClick={() => setMobileOpen(false)}
        />
      )}

      <div className="app-main">
        <header className="topbar">
          <button
            className="icon-button menu-button"
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
          >
            <Menu size={20} />
          </button>

          <button
            className="search-trigger"
            type="button"
            onClick={() => router.push("/markets")}
          >
            <Search size={16} />
            <span>Search assets or pairs</span>
            <kbd>/</kbd>
          </button>

          <div className="topbar-actions">
            <button
              className="icon-button"
              type="button"
              aria-label="Notifications"
            >
              <Bell size={18} />
            </button>

            {user?.role === "SUPER_ADMIN" && (
              <button
                className="admin-button"
                type="button"
                onClick={() => router.push("/admin")}
              >
                Admin
              </button>
            )}
          </div>
        </header>

        <main className="page">
          {children}
        </main>
      </div>

      {/* TradeX chatbot - floating interface */}
      <Chatbot />
    </div>
  );
}
