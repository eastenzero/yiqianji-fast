import { useEffect } from 'react';
import { Outlet, useLocation, Link } from 'react-router-dom';
import { Home, FileEdit, BarChart2, User, Stethoscope, Bell, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';

const navItems = [
  { path: '/', icon: Home, label: '首页' },
  { path: '/record', icon: FileEdit, label: '记录' },
  { path: '/summary', icon: Sparkles, label: '摘要' },
  { path: '/report', icon: BarChart2, label: '报告' },
  { path: '/profile', icon: User, label: '我的' },
];

export default function Layout() {
  const location = useLocation();

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0 });
  }, [location.pathname]);

  return (
    <div className="app-desktop-backdrop min-h-[100dvh] text-on-surface">
      <div className="mobile-app-shell min-h-[100dvh] pb-32">
        {/* Top App Bar */}
        <header className="mobile-app-fixed fixed top-0 z-50 bg-surface/90 backdrop-blur-xl shadow-[0_4px_20px_-2px_rgba(25,28,29,0.06)]">
          <div className="flex justify-between items-center px-5 py-4 w-full">
          <div className="flex items-center gap-3">
            <Stethoscope className="text-primary-container w-7 h-7" />
            <h1 className="text-xl font-bold text-primary tracking-tight font-headline">
              医前记
            </h1>
          </div>
          <button
            className="text-primary p-2 hover:bg-surface-container rounded-full transition-colors active:scale-95 duration-200"
            aria-label="通知"
          >
            <Bell className="w-6 h-6" />
          </button>
        </div>
        </header>

        {/* Main Content Area */}
        <main className="pt-24 px-4 sm:px-5">
          <Outlet />
        </main>

        {/* Bottom Navigation */}
        <nav className="mobile-app-fixed fixed bottom-0 z-50 rounded-t-[2rem] bg-white/95 backdrop-blur-2xl shadow-[0_-8px_32px_rgba(0,102,136,0.08)]">
          <div className="flex justify-around items-center px-2 pb-6 pt-3">
          {navItems.map((item) => {
            const isActive =
              item.path === '/'
                ? location.pathname === '/'
                : location.pathname.startsWith(item.path);
            const Icon = item.icon;

            return (
              <Link
                key={item.path}
                to={item.path}
                className={cn(
                  'flex flex-col items-center justify-center px-4 py-2 transition-all duration-200 active:scale-90 min-w-[56px]',
                  isActive
                    ? 'text-primary'
                    : 'text-outline hover:text-primary-container',
                )}
              >
                <div
                  className={cn(
                    'p-2 rounded-2xl transition-colors',
                    isActive ? 'bg-primary-fixed' : '',
                  )}
                >
                  <Icon size={22} strokeWidth={isActive ? 2.5 : 2} />
                </div>
                <span className="text-[11px] font-bold tracking-wide font-label mt-0.5">
                  {item.label}
                </span>
              </Link>
            );
          })}
        </div>
        </nav>
      </div>
    </div>
  );
}
