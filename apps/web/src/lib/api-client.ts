/**
 * Client เรียก NestJS ผ่าน /api proxy (ดู next.config.mjs rewrites)
 *
 * NFR-02: จัดการ Access Token (15 นาที) + Refresh Token Rotation โดยอัตโนมัติ —
 * ถ้า request ไหนได้ 401 จะลอง refresh ครั้งเดียวแล้ว retry request เดิมให้
 */
const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

function getAccessToken(): string | null {
  return typeof window !== 'undefined' ? localStorage.getItem('accessToken') : null;
}

function getRefreshToken(): string | null {
  return typeof window !== 'undefined' ? localStorage.getItem('refreshToken') : null;
}

function setTokens(accessToken: string, refreshToken: string) {
  localStorage.setItem('accessToken', accessToken);
  localStorage.setItem('refreshToken', refreshToken);
}

export function clearSession() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('accessToken');
  localStorage.removeItem('refreshToken');
  localStorage.removeItem('currentUser');
}

let refreshInFlight: Promise<boolean> | null = null;

async function tryRefreshToken(): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;

  if (!refreshInFlight) {
    refreshInFlight = fetch(`${BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    })
      .then(async (res) => {
        if (!res.ok) return false;
        const body = await res.json();
        setTokens(body.accessToken, body.refreshToken);
        return true;
      })
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }

  return refreshInFlight;
}

interface RequestOptions extends RequestInit {
  /** ข้ามการแนบ Authorization header (เช่น ตอน login) */
  skipAuth?: boolean;
  /** response เป็นไฟล์ (blob) ไม่ใช่ JSON */
  responseType?: 'json' | 'blob';
}

async function request<T>(path: string, options: RequestOptions = {}, isRetry = false): Promise<T> {
  const token = options.skipAuth ? null : getAccessToken();

  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      // FormData ต้องให้ browser ใส่ Content-Type พร้อม boundary เอง
      ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });

  if (res.status === 401 && !options.skipAuth && !isRetry) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      return request<T>(path, options, true);
    }
    clearSession();
    if (typeof window !== 'undefined') window.location.href = '/login';
    throw new ApiError(401, 'กรุณาเข้าสู่ระบบใหม่');
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({ message: res.statusText }));
    const message = Array.isArray(body.message) ? body.message.join(', ') : body.message;
    throw new ApiError(res.status, message ?? 'เกิดข้อผิดพลาด', body);
  }

  if (options.responseType === 'blob') {
    return res.blob() as Promise<T>;
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

const get = <T>(path: string) => request<T>(path, { method: 'GET' });
const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body !== undefined ? JSON.stringify(body) : undefined });
const patch = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'PATCH', body: body !== undefined ? JSON.stringify(body) : undefined });
const put = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'PUT', body: body !== undefined ? JSON.stringify(body) : undefined });
const del = <T>(path: string) => request<T>(path, { method: 'DELETE' });

// ---------------------------------------------------------------------------
// Types (ย่อเท่าที่ UI ใช้จริง — Single Source of Truth ของ Response shape คือ NestJS DTO)
// ---------------------------------------------------------------------------

export type Role = 'SUPER_ADMIN' | 'WARD_ADMIN' | 'HEAD_NURSE' | 'NURSE';
export type NursingLevel = 'RN' | 'PN' | 'NA';
export type PositionLevel = NursingLevel | 'STAFF';
/** ชื่อย่อในตารางและรายงาน */
export const positionLabel = (level: PositionLevel) => (level === 'STAFF' ? 'จนท.' : level);
export type UserStatus = 'ACTIVE' | 'SUSPENDED';
export type WardType = 'ICU' | 'GENERAL' | 'ER' | 'OTHER';
export type RuleType = 'HARD' | 'SOFT';
export type ScheduleStatus = 'DRAFT' | 'REVIEW' | 'APPROVED' | 'PUBLISHED';

export interface CurrentUser {
  id: string;
  fullName: string;
  role: Role;
  hospitalId: string;
  wardId: string | null;
}

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  mustChangePassword: boolean;
  user: CurrentUser;
}

export interface UserRecord {
  id: string;
  employeeCode: string;
  fullName: string;
  email?: string | null;
  phone?: string | null;
  role: Role;
  positionLevel: PositionLevel;
  primaryWardId?: string | null;
  status: UserStatus;
  mustChangePassword?: boolean;
  employmentEndDate?: string | null;
  createdAt: string;
}

export interface Department {
  id: string;
  name: string;
  wards?: Ward[];
}

/** ผู้ลงนามท้ายรายงานตารางเวร เรียงตามช่องที่ 1-4 */
export interface ReportSigner {
  name?: string;
  title?: string;
  position?: string;
}

export interface Ward {
  id: string;
  name: string;
  wardType: WardType;
  departmentId?: string | null;
  department?: Department | null;
  building?: string | null;
  reportSigners?: Array<ReportSigner | null> | null;
}

export interface Hospital {
  id: string;
  name: string;
  address?: string | null;
  logoUrl?: string | null;
  timezone: string;
  minHoursPerMonth?: number | null;
  maxHoursPerMonth?: number | null;
  reportSigners?: Array<ReportSigner | null> | null;
}

export interface ShiftType {
  id: string;
  code: string;
  name: string;
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  compensationRate: string;
}

export interface SchedulingRule {
  id: string;
  wardId?: string | null;
  ruleType: RuleType;
  ruleKey: string;
  parameters: Record<string, unknown>;
  weight?: number | null;
  isActive: boolean;
  calibratedAt?: string | null;
}

export interface Schedule {
  id: string;
  hospitalId: string;
  wardId: string;
  ward?: Ward;
  month: number;
  year: number;
  status: ScheduleStatus;
  publishedAt?: string | null;
  /** มีเฉพาะในรายการตาราง */
  _count?: { assignments: number };
}

export interface ScheduleAssignment {
  id: string;
  scheduleId: string;
  userId: string;
  user: { id: string; fullName: string; employeeCode: string; positionLevel: PositionLevel };
  shiftTypeId: string;
  shiftType: ShiftType;
  date: string;
  isManualOverride: boolean;
  /** เวรนี้เป็น OT ทั้งเวร */
  isOvertime: boolean;
  /** ติ๊ก OT หลังประกาศ มีผลเฉพาะรายงาน OT */
  overtimeClaimed: boolean;
}

export interface ScheduleSummaryRow {
  userId: string;
  fullName: string;
  employeeCode: string;
  totalShifts: number;
  totalHours: number;
  overtimeShifts: number;
  vacationDays: number;
  byShiftTypeCode: Record<string, number>;
}

export interface ScheduleDetail extends Schedule {
  assignments: ScheduleAssignment[];
  summary: ScheduleSummaryRow[];
}

export interface ConflictLocation {
  assignment_id?: string | null;
  user_id: string;
  date: string;
  shift_type_code?: string | null;
}

export interface ConflictViolation {
  rule_key: string;
  message: string;
  locations: ConflictLocation[];
}

export interface ConflictCheckResult {
  is_valid: boolean;
  violations: ConflictViolation[];
  /** กฎที่ตั้งเป็น "เตือน" ไม่กันการอนุมัติ */
  warnings: ConflictViolation[];
}

export interface ScheduleChangeLog {
  id: string;
  changedBy: string;
  details: string[];
  reason: string | null;
  createdAt: string;
}

// FR-AI01 (MVP 2): Auto-suggest ด้วย AI — ดู ADR-0002 + services/ai/app/schemas.py
export type AiJobStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export interface AssignmentExplanation {
  user_id: string;
  date: string;
  shift_type_code: string;
  reasons: string[];
  change_impact_if_swapped?: string | null;
}

export interface QualityScore {
  fairness_index?: number | null;
  gini_coefficient?: number | null;
  predicted_total_ot_hours?: number | null;
  personal_preference_satisfaction_rate?: number | null;
}

export interface InfeasibleReason {
  conflicting_rule_keys: string[];
  explanation: string;
  suggested_relaxations: string[];
}

export interface ScheduleSuggestResultPayload {
  status: 'OPTIMAL' | 'TIMEOUT_BEST_EFFORT' | 'INFEASIBLE';
  assignments: AssignmentExplanation[];
  quality_score?: QualityScore | null;
  infeasible_reason?: InfeasibleReason | null;
  solve_time_seconds: number;
}

export interface AiJob {
  id: string;
  jobType: 'SCHEDULE_SUGGEST' | 'INCREMENTAL_RESOLVE' | 'FORECAST_TRAIN' | 'FATIGUE_BATCH';
  status: AiJobStatus;
  wardId?: string | null;
  resultPayload?: ScheduleSuggestResultPayload | null;
  infeasibleReason?: InfeasibleReason | null;
}

// ---------------------------------------------------------------------------
// API namespaces
// ---------------------------------------------------------------------------

export const authApi = {
  login: (employeeCodeOrEmail: string, password: string) =>
    request<LoginResponse>('/auth/login', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify({ employeeCodeOrEmail, password }),
    }),
  logout: async () => {
    const refreshToken = getRefreshToken();
    if (refreshToken) {
      await request('/auth/logout', { method: 'POST', skipAuth: true, body: JSON.stringify({ refreshToken }) }).catch(
        () => undefined,
      );
    }
    clearSession();
  },
  /** INT-03: จุดเริ่ม Google OAuth — ต้อง full-page navigate (ไม่ใช่ fetch) ไปให้ browser
   * ตาม redirect ของ Google consent screen ได้จริง */
  googleLoginUrl: () => `${BASE}/auth/google`,
  /** INT-03 Step 3: แลก one-time code (จาก /auth/callback?code=...) เป็น token คู่จริง */
  exchangeOauthCode: (code: string) =>
    request<LoginResponse>('/auth/oauth/exchange', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify({ code }),
    }),
};

export interface CreateUserPayload {
  employeeCode: string;
  fullName: string;
  email?: string;
  phone: string;
  password: string;
  role: Role;
  positionLevel: PositionLevel;
  primaryWardId?: string;
  employmentEndDate?: string | null;
}

export const usersApi = {
  me: () => get<UserRecord>('/users/me'),
  changeOwnPassword: (currentPassword: string, newPassword: string) =>
    post('/users/me/change-password', { currentPassword, newPassword }),
  /** รูปของคนในหอ { userId: dataUrl } */
  wardPhotos: (wardId?: string) => get<Record<string, string>>(`/users/photos${wardId ? `?wardId=${wardId}` : ''}`),
  photo: (id: string | 'me') => get<{ dataUrl: string | null }>(`/users/${id}/photo`),
  savePhoto: (id: string | 'me', dataUrl: string | null) => (dataUrl ? put(`/users/${id}/photo`, { dataUrl }) : del(`/users/${id}/photo`)),
  list: () => get<UserRecord[]>('/users'),
  get: (id: string) => get<UserRecord>(`/users/${id}`),
  create: (data: CreateUserPayload) => post<UserRecord>('/users', data),
  update: (id: string, data: Partial<CreateUserPayload>) => patch<UserRecord>(`/users/${id}`, data),
  suspend: (id: string) => del(`/users/${id}`),
  reactivate: (id: string) => post(`/users/${id}/reactivate`),
  resetPassword: (id: string, password: string, mustChange: boolean) => post(`/users/${id}/reset-password`, { password, mustChange }),
};

export const departmentsApi = {
  list: () => get<Department[]>('/departments'),
  create: (name: string) => post<Department>('/departments', { name }),
  update: (id: string, name: string) => patch<Department>(`/departments/${id}`, { name }),
  remove: (id: string) => del(`/departments/${id}`),
};

export interface CreateWardPayload {
  name: string;
  wardType: WardType;
  departmentId?: string;
  building?: string;
  reportSigners?: ReportSigner[];
}

export const wardsApi = {
  list: () => get<Ward[]>('/wards'),
  get: (id: string) => get<Ward>(`/wards/${id}`),
  create: (data: CreateWardPayload) => post<Ward>('/wards', data),
  update: (id: string, data: Partial<CreateWardPayload>) => patch<Ward>(`/wards/${id}`, data),
  remove: (id: string) => del(`/wards/${id}`),
};

export const hospitalApi = {
  getMine: () => get<Hospital>('/hospitals/mine'),
  updateMine: (data: Partial<Hospital>) => patch<Hospital>('/hospitals/mine', data),
};

export interface CreateShiftTypePayload {
  code: string;
  name: string;
  startTime: string;
  endTime: string;
  crossesMidnight?: boolean;
  compensationRate: number;
}

export const shiftTypesApi = {
  list: () => get<ShiftType[]>('/shift-types'),
  /** เตรียมเวร 12 ชม. ถ้ายังไม่มี คืนรายการเวรทั้งหมด */
  ensureTwelveHour: () => post<ShiftType[]>('/shift-types/twelve-hour'),
  create: (data: CreateShiftTypePayload) => post<ShiftType>('/shift-types', data),
  update: (id: string, data: Partial<CreateShiftTypePayload>) => patch<ShiftType>(`/shift-types/${id}`, data),
  remove: (id: string) => del(`/shift-types/${id}`),
};

export interface CreateSchedulingRulePayload {
  wardId?: string;
  ruleType: RuleType;
  ruleKey: string;
  parameters: Record<string, unknown>;
  weight?: number;
  isActive?: boolean;
}

export const schedulingRulesApi = {
  list: (wardId?: string) => get<SchedulingRule[]>(`/scheduling-rules${wardId ? `?wardId=${wardId}` : ''}`),
  create: (data: CreateSchedulingRulePayload) => post<SchedulingRule>('/scheduling-rules', data),
  update: (id: string, data: Partial<CreateSchedulingRulePayload>) =>
    patch<SchedulingRule>(`/scheduling-rules/${id}`, data),
  calibrate: (id: string) => post<SchedulingRule>(`/scheduling-rules/${id}/calibrate`),
  remove: (id: string) => del(`/scheduling-rules/${id}`),
};

export const schedulesApi = {
  list: (query: { wardId?: string; month?: number; year?: number } = {}) => {
    const params = new URLSearchParams();
    if (query.wardId) params.set('wardId', query.wardId);
    if (query.month) params.set('month', String(query.month));
    if (query.year) params.set('year', String(query.year));
    const qs = params.toString();
    return get<Schedule[]>(`/schedules${qs ? `?${qs}` : ''}`);
  },
  create: (data: { wardId: string; month: number; year: number }) => post<Schedule>('/schedules', data),
  get: (id: string) => get<ScheduleDetail>(`/schedules/${id}`),
  summary: (id: string) => get<ScheduleSummaryRow[]>(`/schedules/${id}/summary`),
  upsertAssignment: (id: string, data: { userId: string; shiftTypeId: string; date: string; isOvertime?: boolean; assignmentId?: string; add?: boolean }) =>
    put<ScheduleAssignment>(`/schedules/${id}/assignments`, data),
  claimOvertime: (id: string, assignmentId: string, claimed: boolean) =>
    patch<ScheduleAssignment>(`/schedules/${id}/assignments/${assignmentId}/overtime`, { claimed }),
  removeAssignment: (id: string, assignmentId: string) => del(`/schedules/${id}/assignments/${assignmentId}`),
  /** ลบทั้งตาราง เฉพาะที่ยังไม่อนุมัติ */
  remove: (id: string) => del<{ deleted: number }>(`/schedules/${id}`),
  clearAssignments: (id: string) => del<{ cleared: number }>(`/schedules/${id}/assignments`),
  checkConflicts: (id: string) => post<ConflictCheckResult>(`/schedules/${id}/check-conflicts`),
  changeLogs: (id: string) => get<ScheduleChangeLog[]>(`/schedules/${id}/change-logs`),
  submitForReview: (id: string) => post<Schedule>(`/schedules/${id}/submit-review`),
  approve: (id: string) => post<Schedule>(`/schedules/${id}/approve`),
  publish: (id: string) => post<Schedule>(`/schedules/${id}/publish`),
  sendBack: (id: string, reason: string) => post<Schedule>(`/schedules/${id}/send-back`, { reason }),
  exportUrl: (id: string, format: 'pdf' | 'xlsx') => `${BASE}/schedules/${id}/export?format=${format}`,
  // FR-AI01 ขั้นที่ 5 (MVP 2 Sprint 8): ให้ AI จัดเวรใหม่เฉพาะช่วงวันที่ระบุ
  incrementalResolve: (id: string, data: { startDate: string; endDate: string; reason?: string }) =>
    post<{ aiJobId: string; status: AiJobStatus }>(`/schedules/${id}/incremental-resolve`, data),
};

// FR-R07/FR-R08 (Could Have, MVP 3 Sprint 10): รายงานวิเคราะห์การแลกเวร/การลาหยุด
export interface ShiftSwapHistoryReport {
  month: number;
  year: number;
  total: number;
  byStatus: Record<string, number>;
  byWard: Array<{ wardName: string; count: number }>;
  byUser: Array<{ userId: string; fullName: string; count: number }>;
  items: ShiftSwapRequestRecord[];
}

export interface LeaveAnalysisReport {
  year: number;
  total: number;
  byType: Record<string, number>;
  byStatus: Record<string, number>;
  approvalRatePercent: number | null;
  byWard: Array<{ wardName: string; count: number }>;
  byMonth: number[];
  items: LeaveRequestRecord[];
}

export const reportsApi = {
  shiftSwapHistory: (month: number, year: number) =>
    get<ShiftSwapHistoryReport>(`/reports/shift-swaps?month=${month}&year=${year}`),
  leaveAnalysis: (year: number) => get<LeaveAnalysisReport>(`/reports/leave-analysis?year=${year}`),
};

/** FR-AI01 (MVP 2 Sprint 5): Auto-suggest ตารางเวรด้วย AI — รันแบบ Asynchronous Job Queue */
export const aiJobsApi = {
  enqueueScheduleSuggest: (data: { wardId: string; month: number; year: number; useForecast?: boolean; shiftHours?: number[] }) =>
    post<{ aiJobId: string; status: AiJobStatus; usesForecast: boolean; shiftsWithoutRequirement: string[] }>('/ai-jobs/schedule-suggest', data),
  getStatus: (id: string) => get<AiJob>(`/ai-jobs/${id}`),
  apply: (id: string) => post<Schedule>(`/ai-jobs/${id}/apply`),
};

/** ไม่มีฟิลด์ user เพราะ /my/schedule กรองเฉพาะเวรของตัวเอง (userId = actor.userId) อยู่แล้ว */
export interface PersonalAssignment {
  id: string;
  scheduleId: string;
  userId: string;
  shiftTypeId: string;
  shiftType: ShiftType;
  date: string;
  isManualOverride: boolean;
  /** เวรนี้เป็น OT ทั้งเวร */
  isOvertime: boolean;
}

export interface MyScheduleResponse {
  schedule: Schedule | null;
  assignments: PersonalAssignment[];
  leaves: Array<{ date: string; leaveType: LeaveType }>;
  summary: { totalShifts: number; totalHours: number; vacationDays: number; byShiftTypeCode: Record<string, number> };
}

export interface DepartmentScheduleResponse {
  schedule: Schedule | null;
  assignments: ScheduleAssignment[];
  /** ลาพักร้อนที่อนุมัติแล้ว รายวัน */
  vacations: Array<{ date: string; user: { id: string; fullName: string; employeeCode: string } }>;
}

export interface CalendarEntry {
  date: string;
  shiftTypeCode: string;
  shiftTypeName: string;
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  isOvertime: boolean;
}

// ---------------------------------------------------------------------------
// MVP 3 Sprint 11: Notification Center (FR-U08) — Notification ถูกสร้างตั้งแต่ Sprint 9
// แต่ไม่มีช่องทางอ่านเลย จนกว่าจะมี endpoint ชุดนี้
// ---------------------------------------------------------------------------

export interface NotificationRecord {
  id: string;
  channel: 'IN_APP' | 'EMAIL' | 'SMS' | 'WEB_PUSH';
  category: string;
  title: string;
  body: string;
  isRead: boolean;
  relatedEntityType?: string | null;
  relatedEntityId?: string | null;
  createdAt: string;
}

export const notificationsApi = {
  list: (unreadOnly = false) => get<NotificationRecord[]>(`/notifications${unreadOnly ? '?unreadOnly=true' : ''}`),
  unreadCount: () => get<number>('/notifications/unread-count'),
  markRead: (id: string) => patch<NotificationRecord>(`/notifications/${id}/read`),
  markAllRead: () => patch<{ updated: number }>('/notifications/read-all'),
};

// ---------------------------------------------------------------------------
// MVP 3 Sprint 9: Leave Request (FR-U04/FR-A13/BP-03) + Shift Swap (FR-U03/FR-A12/BP-02)
// ---------------------------------------------------------------------------

export type LeaveType = 'SICK' | 'VACATION' | 'PERSONAL' | 'EMERGENCY' | 'OTHER';
export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type SwapStatus =
  | 'PENDING_COUNTERPARTY'
  | 'PENDING_ADMIN_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface LeaveImpactAssessment {
  affectedShifts: Array<{ date: string; shiftTypeCode: string; scheduleId: string }>;
  understaffedShifts: Array<{ date: string; shiftTypeCode: string; shiftName?: string; currentCount: number; minimumRequired: number }>;
  note?: string;
}

export interface LeaveRequestRecord {
  id: string;
  userId: string;
  user: { id: string; fullName: string; employeeCode: string; primaryWardId?: string | null };
  leaveType: LeaveType;
  startDate: string;
  endDate: string;
  reason: string;
  attachmentUrl?: string | null;
  status: LeaveStatus;
  isEmergency: boolean;
  impactAssessment?: LeaveImpactAssessment | null;
  decidedById?: string | null;
  decidedAt?: string | null;
  rejectionReason?: string | null;
  incrementalResolveJobId?: string | null;
  /** อนุมัติแล้วแต่ผู้ลายังมีเวรค้างในตาราง (มีเฉพาะมุมมองผู้อนุมัติ) */
  needsReplacement?: boolean;
  createdAt: string;
}

export interface LeaveReplacement {
  aiJobId: string;
  status: AiJobStatus;
  explanation: string | null;
  added: Array<{ fullName: string; date: string; shiftName: string }>;
  removed: Array<{ fullName: string; date: string; shiftName: string }>;
}

export type LeaveBalance = Record<'VACATION' | 'SICK' | 'PERSONAL', number>;

export const leavesApi = {
  balance: () => get<LeaveBalance>('/leaves/balance'),
  list: (query: { status?: LeaveStatus; userId?: string } = {}) => {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.userId) params.set('userId', query.userId);
    const qs = params.toString();
    return get<LeaveRequestRecord[]>(`/leaves${qs ? `?${qs}` : ''}`);
  },
  get: (id: string) => get<LeaveRequestRecord>(`/leaves/${id}`),
  findReplacement: (id: string) => post<{ aiJobId: string }>(`/leaves/${id}/replacement`),
  replacement: (id: string) => get<LeaveReplacement>(`/leaves/${id}/replacement`),
  create: (data: {
    leaveType: LeaveType;
    startDate: string;
    endDate: string;
    reason: string;
    attachmentUrl?: string;
    isEmergency?: boolean;
  }) => post<LeaveRequestRecord>('/leaves', data),
  cancel: (id: string) => patch<LeaveRequestRecord>(`/leaves/${id}/cancel`),
  approve: (id: string) => post<LeaveRequestRecord>(`/leaves/${id}/approve`),
  reject: (id: string, rejectionReason: string) =>
    post<LeaveRequestRecord>(`/leaves/${id}/reject`, { rejectionReason }),
};

export interface SwapShift {
  date: string;
  shiftName: string;
  isOvertime: boolean;
}

export interface ShiftSwapRequestRecord {
  id: string;
  requesterId: string;
  requester: { id: string; fullName: string; employeeCode: string };
  counterpartyId: string;
  counterparty: { id: string; fullName: string; employeeCode: string };
  requesterAssignmentId: string;
  counterpartyAssignmentId: string;
  shifts?: { requester: SwapShift | null; counterparty: SwapShift | null };
  status: SwapStatus;
  constraintCheckResult?: ConflictCheckResult | null;
  decidedById?: string | null;
  decidedAt?: string | null;
  rejectionReason?: string | null;
  createdAt: string;
}

export const shiftSwapsApi = {
  list: (query: { status?: SwapStatus } = {}) => {
    const qs = query.status ? `?status=${query.status}` : '';
    return get<ShiftSwapRequestRecord[]>(`/shift-swaps${qs}`);
  },
  get: (id: string) => get<ShiftSwapRequestRecord>(`/shift-swaps/${id}`),
  create: (data: { requesterAssignmentId: string; counterpartyAssignmentId: string }) =>
    post<ShiftSwapRequestRecord>('/shift-swaps', data),
  cancel: (id: string) => patch<ShiftSwapRequestRecord>(`/shift-swaps/${id}/cancel`),
  counterpartyDecision: (id: string, approve: boolean, reason?: string) =>
    post<ShiftSwapRequestRecord>(`/shift-swaps/${id}/counterparty-decision`, { approve, reason }),
  adminDecision: (id: string, approve: boolean, rejectionReason?: string) =>
    post<ShiftSwapRequestRecord>(`/shift-swaps/${id}/admin-decision`, { approve, rejectionReason }),
};

export const nursePortalApi = {
  mySchedule: (month: number, year: number) => get<MyScheduleResponse>(`/my/schedule?month=${month}&year=${year}`),
  myCalendar: (month: number, year: number) => get<{ entries: CalendarEntry[]; leaves: Array<{ date: string; leaveType: LeaveType }> }>(`/my/calendar?month=${month}&year=${year}`),
  departmentSchedule: (month: number, year: number) =>
    get<DepartmentScheduleResponse>(`/my/department-schedule?month=${month}&year=${year}`),
};

// ---------------------------------------------------------------------------
// MVP 4: นำเข้าเวลาลงงาน (INT-01 ผ่านไฟล์) + OT (FR-A14, FR-U06, FR-U07, FR-R02, FR-R03, BP-04)
// ค่า Decimal จาก API เป็น string เสมอ
// ---------------------------------------------------------------------------

export interface AttendanceImportResult {
  id: string | null;
  dryRun: boolean;
  fileName: string;
  totalRows: number;
  createdRows: number;
  updatedRows: number;
  duplicateRows: number;
  flaggedRows: number;
  errorRows: number;
  errors: Array<{ row: number; employeeCode: string; message: string }>;
}

export interface AttendanceImportRecord extends Omit<AttendanceImportResult, 'dryRun'> {
  id: string;
  createdAt: string;
}

export interface AttendanceRecord {
  id: string;
  userId: string;
  user: { id: string; fullName: string; employeeCode: string; primaryWard?: { name: string } | null };
  workDate: string;
  clockIn: string | null;
  clockOut: string | null;
  dataQualityFlag: 'INCOMPLETE_PAIR' | 'INVALID_DURATION' | 'EXCLUDED_BY_ADMIN' | null;
  correctionReason: string | null;
}

/** clockIn/clockOut ที่ส่งเข้าเป็นเวลาท้องถิ่นของโรงพยาบาล "YYYY-MM-DDTHH:MM" */
interface AttendanceTimes {
  clockIn: string;
  clockOut: string;
  reason: string;
}

export const attendanceApi = {
  importFile: (file: File, dryRun: boolean) => {
    const body = new FormData();
    body.append('file', file);
    return request<AttendanceImportResult>(`/attendance/imports?dryRun=${dryRun}`, { method: 'POST', body });
  },
  imports: () => get<AttendanceImportRecord[]>('/attendance/imports'),
  issues: (month: number, year: number) =>
    get<AttendanceRecord[]>(`/attendance/records?month=${month}&year=${year}&issuesOnly=true`),
  create: (data: AttendanceTimes & { userId: string }) => post<AttendanceRecord>('/attendance/records', data),
  correct: (id: string, data: AttendanceTimes) => patch<AttendanceRecord>(`/attendance/records/${id}`, data),
  exclude: (id: string, reason: string) => post<AttendanceRecord>(`/attendance/records/${id}/exclude`, { reason }),
};

export type OvertimeMethod = 'TICKED_SHIFT' | 'AFTER_SHIFT' | 'MONTHLY_THRESHOLD';
export type OvertimeStatus = 'PENDING_REVIEW' | 'DISPUTED' | 'APPROVED' | 'LOCKED';
export type OvertimeLineKind = 'WORKED' | 'ABSENT' | 'LEAVE' | 'UNPLANNED' | 'DATA_ISSUE';

export interface OvertimePolicy {
  method: OvertimeMethod;
  monthlyStandardHours: string | null;
  hourlyRateRn: string;
  hourlyRatePn: string;
  hourlyRateNa: string;
  hourlyRateStaff: string | null;
  withholdingTaxPercent: string;
  graceMinutes: number;
  minOtMinutes: number;
  roundingMinutes: number;
  midnightShiftNextDay: boolean;
}

export interface OvertimePolicyPayload {
  method: OvertimeMethod;
  monthlyStandardHours?: number;
  hourlyRateRn: number;
  hourlyRatePn: number;
  hourlyRateNa: number;
  hourlyRateStaff: number;
  withholdingTaxPercent: number;
  graceMinutes: number;
  minOtMinutes: number;
  roundingMinutes: number;
  midnightShiftNextDay: boolean;
}

export interface OvertimePeriod {
  id: string;
  month: number;
  year: number;
  status: 'OPEN' | 'CLOSED';
  lastCalculatedAt?: string | null;
  closedAt: string | null;
}

export interface OvertimeLine {
  id: string;
  workDate: string;
  kind: OvertimeLineKind;
  shiftName: string | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  clockIn: string | null;
  clockOut: string | null;
  plannedMinutes: number;
  actualMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  calculatedOtMinutes: number;
  otMinutes: number;
  multiplier: string;
  otAmount: string;
  needsReview: boolean;
  resolvedAt: string | null;
  resolutionReason: string | null;
}

export interface OvertimeRecordBase {
  id: string;
  userId: string;
  positionLevel: PositionLevel;
  hourlyRate: string;
  plannedHours: string;
  actualHours: string;
  varianceHours: string;
  otHours: string;
  otAmount: string;
  status: OvertimeStatus;
  explanationNote: string | null;
  returnReason: string | null;
}

export interface OvertimeRecordRow extends OvertimeRecordBase {
  user: { fullName: string; employeeCode: string };
  ward: { name: string } | null;
  unresolvedCount: number;
}

export interface OvertimeRecordDetail extends OvertimeRecordBase {
  user: { fullName: string; employeeCode: string };
  period: OvertimePeriod;
  lines: OvertimeLine[];
}

export interface OvertimeAdjustment {
  id: string;
  user?: { fullName: string; employeeCode: string };
  originalMonth: number;
  originalYear: number;
  hoursDelta: string;
  amountDelta: string;
  reason: string;
}

export interface ManpowerRow {
  wardName: string;
  positionLevel: PositionLevel;
  plannedPeople: number;
  actualPeople: number;
  plannedShifts: number;
  actualShifts: number;
  varianceShifts: number;
  plannedHours: number;
  actualHours: number;
  varianceHours: number;
}

export const overtimeApi = {
  policy: () => get<{ policy: OvertimePolicy | null }>('/overtime/policy'),
  savePolicy: (data: OvertimePolicyPayload) => put<OvertimePolicy>('/overtime/policy', data),
  overview: (month: number, year: number) =>
    get<{ period: OvertimePeriod | null; records: OvertimeRecordRow[]; adjustments: OvertimeAdjustment[] }>(
      `/overtime?month=${month}&year=${year}`,
    ),
  calculate: (month: number, year: number) =>
    post<{ people: number; reopened: number; needsReview: number }>('/overtime/calculate', { month, year }),
  close: (month: number, year: number) => post<{ status: 'CLOSED' }>('/overtime/close', { month, year }),
  record: (id: string) => get<OvertimeRecordDetail>(`/overtime/records/${id}`),
  resolveLine: (id: string, otMinutes: number, reason: string) =>
    patch<OvertimeLine>(`/overtime/lines/${id}`, { otMinutes, reason }),
  approve: (id: string) => post(`/overtime/records/${id}/approve`),
  returnForReview: (id: string, reason: string) => post(`/overtime/records/${id}/return`, { reason }),
  createAdjustment: (data: {
    userId: string;
    originalMonth: number;
    originalYear: number;
    month: number;
    year: number;
    hoursDelta: number;
    amountDelta: number;
    reason: string;
  }) => post<OvertimeAdjustment>('/overtime/adjustments', data),
  mine: (month: number, year: number) =>
    get<{
      period: OvertimePeriod | null;
      record: (OvertimeRecordBase & { lines: OvertimeLine[] }) | null;
      adjustments: OvertimeAdjustment[];
    }>(`/my/overtime?month=${month}&year=${year}`),
  explain: (id: string, reason: string) => post(`/my/overtime/${id}/explain`, { reason }),
  manpower: (month: number, year: number) =>
    get<{ calculatedAt: string | null; rows: ManpowerRow[] }>(`/reports/manpower?month=${month}&year=${year}`),
  download: (month: number, year: number, format: 'xlsx' | 'csv') =>
    downloadFile(
      `/overtime/export?month=${month}&year=${year}&format=${format}`,
      `payroll-ot-${year}-${String(month).padStart(2, '0')}.${format}`,
    ),
};

// ---------------------------------------------------------------------------
// MVP 5: คาดการณ์กำลังคน (FR-AI02, FR-R05, INT-06) + ความเหนื่อยล้า (FR-AI03, FR-R04) + ผู้บริหาร (FR-R06)
// ---------------------------------------------------------------------------

export interface CensusImportResult {
  dryRun: boolean;
  fileName: string;
  totalRows: number;
  createdRows: number;
  updatedRows: number;
  unchangedRows: number;
  errorRows: number;
  errors: Array<{ row: number; wardName: string; message: string }>;
  hasDemoData: boolean;
}

export interface StaffingStandardPayload {
  beds: number;
  patientsPerNurse: Record<string, number>;
  skillMixRn: number;
  skillMixPn: number;
  skillMixNa: number;
  minPerShift: number;
  planLevel: 'P50' | 'P90';
  monthlyHoursPerFte: number;
}

export interface ForecastWard {
  wardId: string;
  wardName: string;
  wardType: WardType;
  standard: StaffingStandardPayload | null;
  census: { days: number; from: string | null; to: string | null };
}

export interface ForecastDetail {
  ward: { id: string; name: string };
  run: {
    id: string;
    modelVersion: string;
    trainedThrough: string;
    usesDemoData: boolean;
    createdAt: string;
    metrics: {
      history_days: number;
      backtest_days: number;
      mape: number | null;
      baseline_mape: number | null;
      p90_coverage: number | null;
      target_mape: number;
    };
    featureImportance: Record<string, number>;
    warnings: string[];
    points: Array<{ date: string; p50: string; p90: string; required: Record<string, Record<NursingLevel, number>> }>;
  } | null;
  history: Array<{ date: string; adc: number }>;
  gap: Array<{
    year: number;
    month: number;
    coveredDays: number;
    daysInMonth: number;
    levels: Array<{ level: NursingLevel; needed: number; available: number; gap: number }>;
  }>;
  accuracy: Array<{ month: string; days: number; mape: number; p90Coverage: number }>;
}

export const forecastApi = {
  wards: () => get<ForecastWard[]>('/forecast/wards'),
  detail: (wardId: string) => get<ForecastDetail>(`/forecast/wards/${wardId}`),
  run: (wardId: string) => post<{ id: string; modelVersion: string }>(`/forecast/wards/${wardId}/run`),
  saveStandard: (wardId: string, data: StaffingStandardPayload) => put(`/forecast/wards/${wardId}/standard`, data),
  importCensus: (file: File, dryRun: boolean) => {
    const body = new FormData();
    body.append('file', file);
    return request<CensusImportResult>(`/forecast/census?dryRun=${dryRun}`, { method: 'POST', body });
  },
};

export type FatigueLevel = 'NORMAL' | 'WARNING' | 'CRITICAL';

export interface FatigueAlert {
  id: string;
  peakDate: string;
  peakScore: number;
  riskLevel: FatigueLevel;
  causes: string[];
  isEstimate: boolean;
  status: 'OPEN' | 'ADJUSTED' | 'NOT_ADJUSTED';
  decisionReason: string | null;
}

export interface FatigueReview {
  id: string;
  note: string;
  response: string | null;
  createdAt: string;
}

export interface FatiguePerson {
  id: string;
  fullName: string;
  employeeCode: string;
  positionLevel: PositionLevel;
  peakScore: number;
  isEstimate: boolean;
  trend: number[];
  alert: FatigueAlert | null;
  reviews: FatigueReview[];
}

export interface FatigueWardSummary {
  wardId: string;
  wardName: string;
  people: number;
  /** null = กลุ่มเล็กเกินไป ไม่แสดงเพื่อความเป็นส่วนตัว */
  atRisk: number | null;
  undecided: number | null;
  structural: boolean;
}

export type FatigueThresholds = Record<WardType, { WARNING: number; CRITICAL: number }>;

export interface FatiguePreview {
  people: number;
  atRisk: number | null;
  details: Array<{ fullName: string; date: string; score: number; riskLevel: FatigueLevel; causes: string[] }> | null;
}

const periodQuery = (month: number, year: number) => `month=${month}&year=${year}`;

export const fatigueApi = {
  calculate: (month: number, year: number) => post<{ people: number; atRisk: number }>('/fatigue/calculate', { month, year }),
  overview: (month: number, year: number) => get<FatigueWardSummary[]>(`/fatigue/overview?${periodQuery(month, year)}`),
  ward: (month: number, year: number) => get<FatiguePerson[]>(`/fatigue/ward?${periodQuery(month, year)}`),
  preview: (scheduleId: string) => get<FatiguePreview>(`/fatigue/schedules/${scheduleId}/preview`),
  decide: (id: string, decision: 'ADJUSTED' | 'NOT_ADJUSTED', reason: string) =>
    post(`/fatigue/alerts/${id}/decision`, { decision, reason }),
  answerReview: (id: string, reason: string) => post(`/fatigue/reviews/${id}/answer`, { reason }),
  policy: () => get<{ thresholds: FatigueThresholds; isDefault: boolean }>('/fatigue/policy'),
  savePolicy: (thresholds: FatigueThresholds) => put('/fatigue/policy', thresholds),
  mine: (month: number, year: number) =>
    get<{
      scores: Array<{ scoreDate: string; score: number; riskLevel: FatigueLevel; causes: string[]; isEstimate: boolean }>;
      alert: FatigueAlert | null;
      reviews: FatigueReview[];
    }>(`/my/fatigue?${periodQuery(month, year)}`),
  requestReview: (month: number, year: number, reason: string) =>
    post(`/my/fatigue/reviews?${periodQuery(month, year)}`, { reason }),
};

export interface ExecutiveKpis {
  averagePatients: number | null;
  patientsPerNurse: number | null;
  otCost: number | null;
  absenteeismRate: number | null;
  turnoverRate: number | null;
}

export interface ExecutiveDashboard {
  otStatus: 'OPEN' | 'CLOSED' | null;
  usesDemoData: boolean;
  total: ExecutiveKpis;
  wards: Array<ExecutiveKpis & { wardId: string; wardName: string; departmentName: string | null; fatigue: FatigueWardSummary }>;
  trend: Array<{ month: number; year: number; otCost: number | null }>;
}

export const executiveApi = {
  dashboard: (month: number, year: number) => get<ExecutiveDashboard>(`/executive/dashboard?${periodQuery(month, year)}`),
};

export interface PublicHoliday {
  id: string;
  date: string;
  name: string;
}

export const holidaysApi = {
  list: (year: number) => get<PublicHoliday[]>(`/holidays?year=${year}`),
  loadDefaults: () => post<{ added: number }>('/holidays/defaults'),
  create: (date: string, name: string) => post<PublicHoliday>('/holidays', { date, name }),
  remove: (id: string) => del(`/holidays/${id}`),
};

/** ดาวน์โหลดไฟล์ผ่าน API (ต้องแนบ Authorization header เอง จึงใช้ลิงก์ตรงไม่ได้) */
async function downloadFile(path: string, fileName: string) {
  const blob = await request<Blob>(path, { method: 'GET', responseType: 'blob' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export const downloadScheduleExport = (scheduleId: string, format: 'pdf' | 'xlsx') =>
  downloadFile(`/schedules/${scheduleId}/export?format=${format}`, `schedule-${scheduleId}.${format}`);

export { getAccessToken };

// ---------------------------------------------------------------------------
// Dashboard และรายงาน PDF ตาม Prototype
// ---------------------------------------------------------------------------
type PerLevel = Record<PositionLevel, number>;
type PerKind<T> = Record<'MORNING' | 'AFTERNOON' | 'NIGHT', T>;
export interface DashboardSummary {
  staff: { total: number; byLevel: PerLevel };
  workingDays: number;
  offDays: number;
  average: PerKind<number | null>;
  trend: Array<{ month: number; year: number; byKind: PerKind<PerLevel>; otHours: number | null; otPeople: number | null }>;
  leaveDays: Partial<Record<LeaveType, number>>;
  workload: {
    people: number;
    streaks: { under3: number; three: number; four: number; over4: number };
    maxStreak: number;
    nightPercent: number | null;
    longWeek: PerLevel;
    averageOtHours: number | null;
  };
}

export const dashboardApi = {
  summary: (month: number, year: number, wardId?: string) =>
    get<DashboardSummary>(`/dashboard/summary?${periodQuery(month, year)}${wardId ? `&wardId=${wardId}` : ''}`),
};

const positionQuery = (position?: string) => (position ? `&position=${position}` : '');
export const reportFiles = {
  schedulePdf: (scheduleId: string, position?: string) =>
    request<Blob>(`/schedules/${scheduleId}/export?format=pdf${positionQuery(position)}`, { responseType: 'blob' }),
  overtimeClaimPdf: (month: number, year: number, wardId: string, position?: string) =>
    request<Blob>(`/reports/overtime-claim?${periodQuery(month, year)}&wardId=${wardId}${positionQuery(position)}`, { responseType: 'blob' }),
};
