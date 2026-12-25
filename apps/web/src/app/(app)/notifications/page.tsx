'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowsRightLeftIcon, BellIcon, BoltIcon, CalendarDaysIcon, CheckIcon, ClockIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { ApiError, notificationsApi, type NotificationRecord } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { canReviewOvertime } from '@/lib/roles';
import { Alert, Button, EmptyState, PageHeader, Spinner } from '@/components/ui';

type Priority = 'high' | 'normal' | 'low';
const PRIORITY: Record<Priority, { label: string; className: string }> = {
  high: { label: 'สูง', className: 'bg-red-100 text-red-800' },
  normal: { label: 'ปกติ', className: 'bg-blue-100 text-blue-800' },
  low: { label: 'ต่ำ', className: 'bg-gray-200 text-gray-700' },
};
interface Meta {
  icon: React.ComponentType<{ className?: string }>;
  priority: Priority;
  /** ปลายทางของหัวหน้า/ผู้ดูแล และของเจ้าของเรื่อง */
  href: (reviewer: boolean) => string;
}
const META: Record<string, Meta> = {
  FATIGUE_ALERT: { icon: BoltIcon, priority: 'high', href: (r) => (r ? '/fatigue' : '/my-fatigue') },
  FATIGUE_WARD: { icon: BoltIcon, priority: 'high', href: () => '/fatigue' },
  FATIGUE_REVIEW: { icon: BoltIcon, priority: 'normal', href: (r) => (r ? '/fatigue' : '/my-fatigue') },
  OVERTIME_DISPUTED: { icon: ClockIcon, priority: 'high', href: () => '/overtime' },
  OVERTIME_REVIEW: { icon: ClockIcon, priority: 'normal', href: (r) => (r ? '/overtime' : '/my-overtime') },
  OVERTIME_APPROVED: { icon: ClockIcon, priority: 'low', href: () => '/my-overtime' },
  SCHEDULE_CHANGED: { icon: CalendarDaysIcon, priority: 'high', href: () => '/my-schedule' },
  LEAVE_REQUEST: { icon: CalendarDaysIcon, priority: 'normal', href: () => '/leaves' },
  LEAVE_DECISION: { icon: CalendarDaysIcon, priority: 'normal', href: () => '/leaves' },
  SWAP_REQUEST: { icon: ArrowsRightLeftIcon, priority: 'normal', href: () => '/shift-swaps' },
  SWAP_DECISION: { icon: ArrowsRightLeftIcon, priority: 'normal', href: () => '/shift-swaps' },
};
const FALLBACK: Meta = { icon: BellIcon, priority: 'normal', href: () => '/dashboard' };
const metaOf = (n: NotificationRecord) => META[n.category] ?? FALLBACK;

const relative = new Intl.RelativeTimeFormat('th', { numeric: 'auto' });
function ago(iso: string) {
  const minutes = Math.round((new Date(iso).getTime() - Date.now()) / 60_000);
  if (minutes > -60) return relative.format(Math.min(minutes, 0), 'minute');
  if (minutes > -1440) return relative.format(Math.round(minutes / 60), 'hour');
  return relative.format(Math.round(minutes / 1440), 'day');
}

type Filter = 'all' | 'unread' | 'urgent';
const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'ทั้งหมด' },
  { value: 'unread', label: 'ยังไม่อ่าน' },
  { value: 'urgent', label: 'ด่วน' },
];

/** FR-U08 */
export default function NotificationsPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<NotificationRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const load = useCallback(
    () => notificationsApi.list().then(setItems).catch((e) => setError(e instanceof ApiError ? e.message : 'โหลดการแจ้งเตือนไม่สำเร็จ')),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);
  if (!user) return null;
  const reviewer = canReviewOvertime(user.role);

  async function mark(id?: string) {
    setError(null);
    try {
      if (id) await notificationsApi.markRead(id);
      else await notificationsApi.markAllRead();
      setItems((prev) => prev && prev.map((n) => (!id || n.id === id ? { ...n, isRead: true } : n)));
      window.dispatchEvent(new Event('notifications-changed'));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'บันทึกไม่สำเร็จ');
    }
  }
  const query = search.trim().toLowerCase();
  const shown = items?.filter(
    (n) =>
      (filter === 'all' || (filter === 'unread' ? !n.isRead : metaOf(n).priority === 'high')) &&
      (!query || `${n.title} ${n.body}`.toLowerCase().includes(query)),
  );
  return (
    <div>
      <PageHeader
        title="แจ้งเตือน"
        icon={BellIcon}
        actions={
          items?.some((n) => !n.isRead) && (
            <Button variant="secondary" onClick={() => mark()}>
              อ่านทั้งหมด
            </Button>
          )
        }
      />
      {error && <Alert>{error}</Alert>}
      <div className="rounded-[20px] bg-brand-rail p-4 md:p-6">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div role="group" aria-label="กรองการแจ้งเตือน" className="flex gap-2">
            {FILTERS.map((f) => (
              <button
                key={f.value}
                aria-pressed={filter === f.value}
                onClick={() => setFilter(f.value)}
                className={`h-10 rounded-lg px-4 text-base ${filter === f.value ? 'bg-brand font-medium text-white' : 'border border-field-border bg-white text-ink-muted hover:bg-brand-mist'}`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <label className="relative min-w-[200px] flex-1">
            <span className="sr-only">ค้นหา</span>
            <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-2.5 h-5 w-5 text-ink-muted" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาการแจ้งเตือน"
              className="h-10 w-full rounded-lg border border-field-border bg-white pl-10 pr-3 text-base focus:border-brand focus:outline-none"
            />
          </label>
        </div>
        {!shown && !error && <Spinner />}
        {shown?.length === 0 && <EmptyState label={query ? 'ไม่พบรายการที่ค้นหา' : 'ไม่มีการแจ้งเตือน'} />}
        <ul className="space-y-3">
          {shown?.map((n) => {
            const meta = metaOf(n);
            return (
              <li key={n.id} className={`flex gap-3 rounded-[10px] border bg-white p-4 ${n.isRead ? 'border-transparent' : 'border-brand-line'}`}>
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-mist text-brand">
                  <meta.icon className="h-6 w-6" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-base">
                    <span className={n.isRead ? '' : 'font-bold'}>{n.title}</span>
                    <span className={`rounded-full px-2 text-sm ${PRIORITY[meta.priority].className}`}>{PRIORITY[meta.priority].label}</span>
                    {!n.isRead && <span className="h-2.5 w-2.5 rounded-full bg-brand-action" role="img" aria-label="ยังไม่อ่าน" />}
                  </p>
                  <p className="mt-0.5 text-base text-ink-muted">{n.body}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-4 text-sm text-ink-muted">
                    <time dateTime={n.createdAt}>{ago(n.createdAt)}</time>
                    <Link href={meta.href(reviewer)} onClick={() => !n.isRead && mark(n.id)} className="font-medium text-brand hover:underline">
                      เปิดดู
                    </Link>
                  </p>
                </div>
                {!n.isRead && (
                  <button onClick={() => mark(n.id)} className="h-9 w-9 shrink-0 rounded-lg text-[#15803D] hover:bg-green-50" aria-label={`ทำเครื่องหมายว่าอ่านแล้ว: ${n.title}`}>
                    <CheckIcon className="mx-auto h-5 w-5" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
