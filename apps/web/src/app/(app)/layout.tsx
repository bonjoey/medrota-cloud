'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Bars3Icon,
  CalendarDaysIcon,
  ChartPieIcon,
  ChevronDownIcon,
  ClockIcon,
  Cog6ToothIcon,
  EllipsisVerticalIcon,
  PresentationChartLineIcon,
  ViewColumnsIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { BellIcon } from '@heroicons/react/24/solid';
import { useAuth } from '@/lib/auth-context';
import { HospitalProvider, useHospital } from '@/lib/hospital-context';
import {
  canEditSchedule, canManageHospitalSettings,
  canManageOrgStructure,
  canManagePayroll,
  canReviewOvertime,
  canViewUsers,
} from '@/lib/roles';
import { PHOTO_CHANGED } from '@/lib/photo';
import { notificationsApi, usersApi, type Role } from '@/lib/api-client';
import { Avatar } from '@/components/ui';
import { BrandLogo } from '@/components/brand-logo';

type Icon = React.ComponentType<{ className?: string }>;
interface NavLink {
  href: string;
  label: string;
  show: (role: Role) => boolean;
}
interface NavGroup {
  label: string;
  short: string;
  icon: Icon;
  items: NavLink[];
}

const everyone = () => true;

/** FR-A03: เมนู Dynamic ตามบทบาท — แสดงเฉพาะเมนูที่ Role นั้นมีสิทธิ์ (จัดกลุ่มตาม Prototype) */
const NAV_GROUPS: NavGroup[] = [
  {
    label: 'จัดตารางเวร',
    short: 'ตารางเวร',
    icon: CalendarDaysIcon,
    items: [
      { href: '/schedules', label: 'ตารางเวร', show: canEditSchedule },
      { href: '/department-schedule', label: 'ตารางเวรหน่วยงาน', show: everyone },
      { href: '/my-schedule', label: 'เวรของฉัน', show: everyone },
      { href: '/my-calendar', label: 'ปฏิทินของฉัน', show: everyone },
      { href: '/leaves', label: 'คำขอลา', show: everyone },
      { href: '/shift-swaps', label: 'แลกเวร', show: everyone },
      { href: '/forecast', label: 'คาดการณ์กำลังคน', show: canReviewOvertime },
    ],
  },
  {
    label: 'เวลาทำงานและ OT',
    short: 'OT',
    icon: ClockIcon,
    items: [
      { href: '/my-overtime', label: 'OT ของฉัน', show: everyone },
      { href: '/attendance', label: 'เวลาลงงาน', show: canReviewOvertime },
      { href: '/overtime', label: 'ตรวจและเบิก OT', show: canReviewOvertime },
    ],
  },
  {
    label: 'รายงานสถิติ',
    short: 'รายงาน',
    icon: ChartPieIcon,
    items: [
      { href: '/reports/performance', label: 'ผลการปฏิบัติงานขึ้นเวร', show: canViewUsers },
      { href: '/reports/overtime-claim', label: 'ผลการเบิกเงินล่วงเวลา', show: canReviewOvertime },
      { href: '/fatigue', label: 'วิเคราะห์ความเหนื่อยล้า', show: canReviewOvertime },
      { href: '/my-fatigue', label: 'ความเหนื่อยล้าของฉัน', show: everyone },
      { href: '/reports', label: 'กำลังคน แลกเวร และการลา', show: canViewUsers },
      { href: '/executive', label: 'ภาพรวมผู้บริหาร', show: canManagePayroll },
    ],
  },
  {
    label: 'ตั้งค่าระบบ',
    short: 'ตั้งค่า',
    icon: Cog6ToothIcon,
    items: [
      { href: '/users', label: 'ผู้ใช้งาน', show: canViewUsers },
      { href: '/wards', label: 'หอผู้ป่วย', show: canManageOrgStructure },
      { href: '/departments', label: 'แผนก', show: canManageOrgStructure },
      { href: '/shift-types', label: 'ประเภทเวร', show: canManageOrgStructure },
      { href: '/scheduling-rules', label: 'กฎการจัดเวร', show: canManageOrgStructure },
      { href: '/holidays', label: 'วันหยุดราชการ', show: canManageOrgStructure },
      { href: '/hospital-settings', label: 'ตั้งค่าโรงพยาบาล', show: canManageHospitalSettings },
    ],
  },
];

/** หน้าที่ต้องการพื้นที่กว้าง ใช้แถบไอคอนแคบตาม Prototype */
const isWidePage = (pathname: string) => pathname.startsWith('/schedules/') || pathname === '/department-schedule';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !user) router.replace('/login');
  }, [loading, user, router]);

  if (loading || !user) {
    return <div className="flex min-h-screen items-center justify-center text-sm text-ink-muted">กำลังโหลด...</div>;
  }
  return (
    <HospitalProvider>
      <Shell role={user.role}>{children}</Shell>
    </HospitalProvider>
  );
}

function Shell({ role, children }: { role: Role; children: React.ReactNode }) {
  const pathname = usePathname();
  const hospital = useHospital();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [expandedOnWide, setExpandedOnWide] = useState(false);
  const wide = isWidePage(pathname);
  const slim = wide && !expandedOnWide;

  useEffect(() => {
    setDrawerOpen(false);
    setExpandedOnWide(false);
  }, [pathname]);

  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => i.show(role)) })).filter((g) => g.items.length > 0);
  const hrefs = groups.flatMap((g) => g.items.map((i) => i.href));
  // เลือกเส้นทางที่ยาวที่สุด ไม่เช่นนั้น /reports จะติดสถานะเลือกพร้อมกับ /reports/performance
  const activeHref = hrefs.filter((h) => pathname === h || pathname.startsWith(`${h}/`)).sort((a, b) => b.length - a.length)[0];

  return (
    <div className="flex min-h-screen">
      <aside
        className={`sticky top-0 hidden h-screen shrink-0 flex-col md:flex print:hidden ${slim ? 'w-16 bg-brand-rail' : 'w-[227px] bg-brand-mist'}`}
      >
        {slim ? (
          <Rail groups={groups} activeHref={activeHref} pathname={pathname} onExpand={() => setExpandedOnWide(true)} />
        ) : (
          <Sidebar groups={groups} activeHref={activeHref} pathname={pathname} onCollapse={wide ? () => setExpandedOnWide(false) : undefined} />
        )}
      </aside>

      {drawerOpen && (
        <div className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={() => setDrawerOpen(false)}>
          <div className="flex h-full w-[260px] flex-col bg-brand-mist" onClick={(e) => e.stopPropagation()}>
            <Sidebar groups={groups} activeHref={activeHref} pathname={pathname} onCollapse={() => setDrawerOpen(false)} />
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 px-4 pt-4 md:justify-end md:px-6 print:hidden">
          <div className="flex min-w-0 items-center gap-2 md:hidden">
            <button onClick={() => setDrawerOpen(true)} className="rounded-lg p-2 text-brand hover:bg-brand-mist" aria-label="เปิดเมนู">
              <Bars3Icon className="h-6 w-6" />
            </button>
            <BrandLogo src={hospital?.logoUrl} alt={hospital?.name ?? 'โลโก้โรงพยาบาล'} size={36} />
          </div>
          <div className="flex items-center gap-3">
            <Link href="/profile" className="rounded-lg p-1 text-brand hover:bg-brand-mist" aria-label="ตั้งค่าโปรไฟล์">
              <Cog6ToothIcon className="h-8 w-8" />
            </Link>
            <NotificationBell />
            <UserMenu />
          </div>
        </header>
        <main className="min-w-0 flex-1 px-4 pb-8 pt-4 md:px-6">{children}</main>
      </div>
    </div>
  );
}

interface NavProps {
  groups: NavGroup[];
  activeHref?: string;
  pathname: string;
}

function Sidebar({ groups, activeHref, pathname, onCollapse }: NavProps & { onCollapse?: () => void }) {
  const hospital = useHospital();
  const onDashboard = pathname === '/dashboard';
  const activeGroup = groups.find((g) => g.items.some((i) => i.href === activeHref))?.label;
  const [open, setOpen] = useState<string[]>([]);
  useEffect(() => {
    if (activeGroup) setOpen((prev) => (prev.includes(activeGroup) ? prev : [...prev, activeGroup]));
  }, [activeGroup]);

  return (
    <>
      <div className="relative flex flex-col items-center px-3 pb-4 pt-4 text-center">
        {onCollapse && (
          <button onClick={onCollapse} className="absolute right-2 top-2 rounded p-1 text-ink-muted hover:bg-white" aria-label="ย่อเมนู">
            <XMarkIcon className="h-5 w-5" />
          </button>
        )}
        <BrandLogo src={hospital?.logoUrl} alt={hospital?.name ?? 'โลโก้โรงพยาบาล'} size={88} />
        <p className="mt-2 text-lg font-bold text-brand">Smart Nurse Shift</p>
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-6" aria-label="เมนูหลัก">
        <Link
          href="/dashboard"
          aria-current={onDashboard ? 'page' : undefined}
          className={`relative flex h-10 items-center gap-2 rounded-lg px-3 text-base ${onDashboard ? 'bg-brand-sage font-medium text-ink' : 'text-ink-muted hover:bg-white/70'}`}
        >
          {onDashboard && <span className="absolute -left-3 h-10 w-1.5 rounded-r bg-brand-sage" />}
          <PresentationChartLineIcon className="h-6 w-6" /> Dashboard
        </Link>
        {groups.map((g) => {
          const isOpen = open.includes(g.label);
          return (
            <div key={g.label}>
              <button
                onClick={() => setOpen((prev) => (isOpen ? prev.filter((x) => x !== g.label) : [...prev, g.label]))}
                aria-expanded={isOpen}
                className={`flex h-10 w-full items-center gap-2 rounded-lg px-3 text-base hover:bg-white/70 ${g.label === activeGroup ? 'font-medium text-ink' : 'text-ink-muted'}`}
              >
                <g.icon className="h-6 w-6 shrink-0" />
                <span className="flex-1 truncate text-left">{g.label}</span>
                <ChevronDownIcon className={`h-4 w-4 transition-transform ${isOpen ? '' : '-rotate-90'}`} />
              </button>
              {isOpen && (
                <ul className="mt-1 space-y-1">
                  {g.items.map((item) => {
                    const active = item.href === activeHref;
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          aria-current={active ? 'page' : undefined}
                          className={`flex min-h-9 items-center gap-2 rounded-lg py-1 pl-5 pr-2 text-sm ${active ? 'bg-brand-sage font-medium text-ink' : 'text-ink-muted hover:bg-white/70'}`}
                        >
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
                          {item.label}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </nav>
    </>
  );
}

function Rail({ groups, activeHref, pathname, onExpand }: NavProps & { onExpand: () => void }) {
  const hospital = useHospital();
  const links = [
    { href: '/dashboard', label: 'Dashboard', icon: PresentationChartLineIcon as Icon, active: pathname === '/dashboard' },
    ...groups.map((g) => ({ href: g.items[0].href, label: g.short, icon: g.icon, active: g.items.some((i) => i.href === activeHref) })),
  ];
  return (
    <nav className="flex flex-col items-center gap-5 pt-2" aria-label="เมนูหลัก">
      <BrandLogo src={hospital?.logoUrl} alt={hospital?.name ?? 'โลโก้โรงพยาบาล'} size={53} />
      {links.map((l) => (
        <Link key={l.label} href={l.href} className={`flex w-full flex-col items-center gap-0.5 text-[11px] ${l.active ? 'font-bold text-brand' : 'text-ink-muted hover:text-brand'}`}>
          <l.icon className="h-7 w-7" />
          {l.label}
        </Link>
      ))}
      <button onClick={onExpand} className="rounded p-1 text-ink-muted hover:text-brand" aria-label="ขยายเมนู">
        <ViewColumnsIcon className="h-7 w-7" />
      </button>
    </nav>
  );
}

function UserMenu() {
  const [photo, setPhoto] = useState<string | null>(null);
  const { user, logout } = useAuth();
  const hospital = useHospital();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    const refresh = () => usersApi.photo('me').then((p) => setPhoto(p.dataUrl)).catch(() => undefined);
    refresh();
    window.addEventListener(PHOTO_CHANGED, refresh);
    return () => window.removeEventListener(PHOTO_CHANGED, refresh);
  }, [userId]);
  if (!user) return null;
  const itemClass = 'block w-full px-4 py-2.5 text-left text-base hover:bg-brand-mist';
  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`เมนูผู้ใช้ ${user.fullName}`}
        className="flex h-[55px] items-center gap-2 rounded-lg bg-[#89B3D9] pl-2 pr-1 text-left"
      >
        <Avatar name={user.fullName} photo={photo ?? undefined} size={32} />
        <span className="hidden max-w-[150px] sm:block">
          <span className="block truncate text-base font-medium leading-5 text-ink">{user.fullName}</span>
          <span className="block truncate text-sm leading-5 text-ink">{hospital?.name}</span>
        </span>
        <EllipsisVerticalIcon className="h-5 w-5 text-ink" />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-52 overflow-hidden rounded-lg border border-field-border bg-white py-1 shadow-lg">
          <Link href="/profile" className={itemClass} onClick={() => setOpen(false)}>
            โปรไฟล์ของฉัน
          </Link>
          <Link href="/change-password" className={itemClass}>
            เปลี่ยนรหัสผ่าน
          </Link>
          <button onClick={logout} className={`${itemClass} text-risk-critical`}>
            ออกจากระบบ
          </button>
        </div>
      )}
    </div>
  );
}

/** FR-U08: จำนวนที่ยังไม่อ่าน poll ทุก 30 วินาที และเมื่อหน้าแจ้งเตือนส่งสัญญาณว่าอ่านแล้ว */
function NotificationBell() {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let mounted = true;
    const poll = () => {
      notificationsApi
        .unreadCount()
        .then((count) => mounted && setUnread(count))
        .catch(() => undefined);
    };
    poll();
    const interval = setInterval(poll, 30_000);
    window.addEventListener('notifications-changed', poll);
    return () => {
      mounted = false;
      clearInterval(interval);
      window.removeEventListener('notifications-changed', poll);
    };
  }, []);
  return (
    <Link href="/notifications" className="relative rounded-lg p-1 text-brand hover:bg-brand-mist" aria-label={`การแจ้งเตือน ยังไม่อ่าน ${unread} รายการ`}>
      <BellIcon className="h-9 w-9" />
      {unread > 0 && (
        <span className="absolute inset-x-0 top-3 text-center text-xs font-bold text-white">{unread > 9 ? '9+' : unread}</span>
      )}
    </Link>
  );
}
