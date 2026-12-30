import { HttpService } from '@nestjs/axios';
import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { AxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';

/** ต้อง sync กับ app/schemas.py::SchedulingRule ของ services/ai เป๊ะ ๆ (ADR-0002) */
export interface AiSchedulingRule {
  rule_key: string;
  rule_type: 'HARD' | 'SOFT';
  parameters: Record<string, unknown>;
  weight?: number | null;
}

export interface AiShiftTypeMeta {
  code: string;
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  /** MVP 2 Sprint 6: ใช้คำนวณ QualityScore.predicted_total_ot_hours ฝั่ง services/ai
   * (shift_hours() * จำนวนเวรที่ compensationRate > 1.0) — ไม่ใช้ใน check-conflicts
   * แต่ต้องส่งมาด้วยเสมอเพราะ schema ฝั่ง Python (ScheduleSuggestRequest.shift_types)
   * เป็น dict เดียวกันที่ reuse กับ ConflictCheckRequestPayload */
  compensationRate: number;
}

export interface ConflictCheckAssignmentPayload {
  assignment_id: string;
  user_id: string;
  date: string; // "YYYY-MM-DD"
  shift_type_code: string;
  /** ใช้แยกชั่วโมงเวรปกติออกจาก OT */
  is_overtime?: boolean;
}

export interface ConflictCheckRequestPayload {
  hospital_id: string;
  ward_id: string;
  month: number;
  year: number;
  assignments: ConflictCheckAssignmentPayload[];
  /** เจ้าหน้าที่ประจำแผนก ไม่นับในจำนวนคนขั้นต่ำต่อเวร */
  support_user_ids?: string[];
  /** เวรช่วงวันก่อน/หลังเดือน ใช้นับเวรต่อเนื่องข้ามเดือนเท่านั้น */
  adjacent_assignments?: ConflictCheckAssignmentPayload[];
  shift_types: AiShiftTypeMeta[];
  rules: AiSchedulingRule[];
  approved_leaves?: Array<{ user_id: string; start_date: string; end_date: string }>;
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
  /** กฎที่ตั้งเป็น "เตือน" ไม่ทำให้ is_valid เป็น false */
  warnings?: ConflictViolation[];
}

export type RequiredByShift = Record<string, { RN: number; PN: number; NA: number }>;

/** ต้องตรงกับ ForecastRequest / ForecastResponse ใน services/ai/app/schemas.py */
export interface ForecastRequestPayload {
  ward_id: string;
  ward_type: string;
  horizon_days: number;
  history: Array<{ date: string; adc: number }>;
  planned_admissions: Record<string, number>;
  holidays: string[];
  standard: {
    patients_per_nurse: Record<string, number>;
    skill_mix: { RN: number; PN: number; NA: number };
    min_per_shift: number;
    plan_level: string;
  };
}

export interface ForecastResponsePayload {
  model_version: string;
  trained_through: string;
  points: Array<{ date: string; p50: number; p90: number; required: RequiredByShift }>;
  metrics: Record<string, number | null>;
  feature_importance: Record<string, number>;
  warnings: string[];
}

/** ต้องตรงกับ FatigueBatchRequest / FatigueScoreResult — เวลาเป็นเวลาท้องถิ่นไม่มี offset */
export interface FatigueBatchPayload {
  start_date: string;
  end_date: string;
  thresholds?: Record<string, { WARNING: number; CRITICAL: number }>;
  people: Array<{
    user_id: string;
    ward_type: string;
    shifts: Array<{ shift_date: string; start: string; end: string; is_night: boolean; is_estimate: boolean }>;
  }>;
}

export interface FatigueScorePayload {
  user_id: string;
  score_date: string;
  score: number;
  factors: Record<string, number>;
  causes: string[];
  risk_level: 'NORMAL' | 'WARNING' | 'CRITICAL';
  is_estimate: boolean;
}

/** ADR-0002: ชั้นเชื่อมต่อกับ services/ai (Python FastAPI) — ดู ai-service.module.ts */
@Injectable()
export class AiServiceClient {
  private readonly logger = new Logger(AiServiceClient.name);

  constructor(private readonly http: HttpService) {}

  /** รอได้ถึง 1 นาที เพราะบน Cloud บริการนี้หลับเมื่อไม่มีคนใช้ ครั้งแรกต้องรอเปิดเครื่อง */
  checkConflicts(payload: ConflictCheckRequestPayload) {
    return this.post<ConflictCheckResult>('/api/v1/ai/schedules/check-conflicts', payload, 'ตรวจสอบกฎระเบียบ', 60_000);
  }

  /** ฝึกและวัดผลย้อนหลังในคำขอเดียว ใช้เวลาหลายวินาทีต่อ Ward */
  forecast(payload: ForecastRequestPayload) {
    return this.post<ForecastResponsePayload>('/api/v1/ai/forecast', payload, 'คาดการณ์กำลังคน', 120_000);
  }

  scoreFatigue(payload: FatigueBatchPayload) {
    return this.post<FatigueScorePayload[]>('/api/v1/ai/fatigue-score/batch', payload, 'คำนวณความเหนื่อยล้า', 60_000);
  }

  private async post<T>(path: string, payload: unknown, label: string, timeout: number, retry = true): Promise<T> {
    try {
      return (await firstValueFrom(this.http.post<T>(path, payload, { timeout }))).data;
    } catch (error) {
      const { response, message, code } = error as AxiosError<{ detail?: unknown }>;
      if (response?.status === 422 && typeof response.data?.detail === 'string') {
        throw new BadRequestException(response.data.detail);
      }
      const platformError = response?.headers?.['x-vercel-error'];
      this.logger.error(`เรียก AI Service (${label}) ไม่สำเร็จ: ${message}${platformError ? ` (${platformError})` : ''}`);
      // ต่อไม่ติดระหว่างเครื่องกำลังเปิด ลองใหม่ได้ เพราะทุก endpoint แค่คำนวณ ไม่บันทึกอะไร
      const waking = response ? [502, 504].includes(response.status) : code !== 'ECONNABORTED';
      if (retry && waking) return this.post<T>(path, payload, label, timeout, false);
      throw new ServiceUnavailableException(`ระบบ${label} (AI Service) ไม่พร้อมใช้งานในขณะนี้ กรุณาลองใหม่อีกครั้ง`);
    }
  }
}
