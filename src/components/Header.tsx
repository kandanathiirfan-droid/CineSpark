import { useState } from 'react';
import { LogOut, Menu, User, X } from 'lucide-react';
import type { AppView, UserProfile } from '../types';

interface HeaderProps {
  view: AppView;
  user: UserProfile | null;
  onNavigate: (view: AppView) => void;
  onOpenShortcuts: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
}

export function Header({
  view,
  user,
  onNavigate,
  onOpenShortcuts,
  onOpenAuth,
  onLogout,
}: HeaderProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems: { label: string; active: boolean; onClick: () => void }[] = [
    { label: 'Discover', active: view === 'discover', onClick: () => onNavigate('discover') },
    { label: 'Upcoming', active: view === 'upcoming', onClick: () => onNavigate('upcoming') },
    { label: 'My Bookings', active: view === 'bookings', onClick: () => onNavigate('bookings') },
    { label: 'Shortcuts', active: false, onClick: onOpenShortcuts },
  ];

  return (
    <header className="sticky top-0 z-50 mm-glass-strong border-b border-white/10 no-print">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('discover')}
          className="font-display text-2xl sm:text-3xl font-extrabold tracking-wider text-white hover:text-[#f4c44e] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f02aa6] rounded-md"
        >
          Movie Magic
        </button>

        {/* Zone 2: 4 concise single-line nav links */}
        <nav aria-label="Primary" className="hidden md:flex items-center gap-7 text-sm font-medium">
          {navItems.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={item.onClick}
              className={`relative py-1 whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f02aa6] rounded-sm ${
                item.active ? 'text-[#f4c44e]' : 'text-[#c9c0df] hover:text-white'
              }`}
            >
              {item.label}
              {item.active && (
                <span className="absolute left-0 right-0 -bottom-1 h-0.5 bg-gradient-to-r from-[#f02aa6] to-[#f4c44e] rounded-full" />
              )}
            </button>
          ))}
        </nav>

        {/* Zone 3: 1 primary action */}
        <div className="flex items-center gap-3 shrink-0">
          {user ? (
            <div className="hidden sm:flex items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigate('bookings')}
                className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white/8 hover:bg-white/14 border border-white/12 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0"
              >
                <User className="w-3.5 h-3.5 text-[#f4c44e]" />
                <span className="max-w-[120px] truncate">{user.name.split(' ')[0]}</span>
              </button>
              <button
                type="button"
                onClick={onLogout}
                title="Sign out"
                aria-label="Sign out"
                className="p-2 rounded-lg bg-white/5 hover:bg-[#f02aa6]/20 border border-white/10 text-[#c9c0df] hover:text-white transition-colors shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="hidden sm:inline-flex items-center justify-center px-4 py-2 rounded-lg bg-gradient-to-r from-[#f02aa6] to-[#d41e8c] hover:from-[#ff42b9] hover:to-[#e3279a] text-xs font-semibold text-white shadow-[0_0_24px_rgba(240,42,166,0.35)] transition-all whitespace-nowrap shrink-0"
            >
              Sign In
            </button>
          )}

          <button
            type="button"
            onClick={() => setMobileOpen((o) => !o)}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="md:hidden p-2 rounded-lg bg-white/6 border border-white/10 text-white shrink-0"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="md:hidden border-t border-white/10 bg-[#0d0818]/98 px-4 py-4 space-y-2">
          {navItems.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => {
                setMobileOpen(false);
                item.onClick();
              }}
              className={`w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                item.active ? 'bg-[#f02aa6]/20 text-[#f4c44e]' : 'text-[#d8d0ee] hover:bg-white/6'
              }`}
            >
              {item.label}
            </button>
          ))}
          <div className="pt-2 border-t border-white/10">
            {user ? (
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onLogout();
                }}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white/8 text-sm font-medium text-white"
              >
                <LogOut className="w-4 h-4" />
                Sign Out ({user.name.split(' ')[0]})
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onOpenAuth();
                }}
                className="w-full px-4 py-2.5 rounded-lg bg-[#f02aa6] text-sm font-semibold text-white"
              >
                Sign In / Register
              </button>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
