"""
Pydantic schemas — เป็น Single Source of Truth ของสัญญา API ร่วมกับ NestJS
ตาม ADR-0002 (packages/shared/contracts/ai-service.openapi.yaml ต้อง sync กับไฟล์นี้)
"""
from __future__ import annotations

from datetime import date, datetime
from enum import Enum
from typing import Any

from pydantic import BaseModel, Field, model_validator


class RuleType(str, Enum):
    HARD = "HARD"
    SOFT = "SOFT"


class SchedulingRule(BaseModel):
    """FR-A07: กฎระเบียบเวร — รูปแบบต้องตรงกับ Prisma model SchedulingRule.parameters"""

    rule_key: str
    rule_type: RuleType
    parameters: dict[str, Any]
    weight: float | None = None  # เฉพาะ SOFT


class StaffMember(BaseModel):
    user_id: str
    position_level: str  # RN | PN | NA
    ward_id: str


class RequiredFte(BaseModel):
    date: date
    shift_type_code: str
    rn: int
    pn: int
    na: int


class ResolveWindow(BaseModel):
    """FR-AI01 ขั้นที่ 5 (MVP 2 Sprint 8): ช่วงวันที่ยอมให้ Solver เปลี่ยนแปลงได้
    ในโหมด Incremental Re-solve — วันนอกช่วงนี้ถูกตรึงตาม fixed_assignments ทั้งหมด"""

    start_date: date
    end_date: date


class ScheduleSuggestRequest(BaseModel):
    """FR-AI01: Input ของ POST /ai/schedules/suggest"""

    hospital_id: str
    ward_id: str
    month: int = Field(ge=1, le=12)
    year: int
    staff: list[StaffMember]
    shift_types: list[dict[str, Any]]
    allowed_shift_codes: list[str] = []  # เวรที่ให้ AI ใช้จัด เช่น เฉพาะ 8 ชม. (ว่าง = ทุกเวร) ส่วน shift_types ต้องส่งครบเพื่ออ่านกฎ
    rules: list[SchedulingRule]
    approved_leaves: list[dict[str, Any]] = []
    fixed_assignments: list[ConflictCheckAssignment] = []
    """MVP 2 Sprint 8: เวรที่มีอยู่แล้วและต้อง "ตรึง" ไว้ไม่ให้ Solver แก้ — ใช้คู่กับ
    resolve_window เพื่อทำ Incremental Re-solve (จัดใหม่เฉพาะช่วงที่ได้รับผลกระทบ)
    ถ้าไม่ส่ง resolve_window มาด้วย ฟิลด์นี้จะถูกเมิน (ถือเป็นการจัดใหม่ทั้งเดือนตามปกติ)"""
    resolve_window: ResolveWindow | None = None
    keep_assigned_in_window: bool = False  # หาคนแทนผู้ลา: คนที่มีเวรในช่วงนั้นอยู่แล้วต้องได้เวรเดิม เติมได้เฉพาะที่ว่าง
    required_fte: list[RequiredFte] = []  # จาก FR-AI02 — Hard Constraint เพิ่มจากขั้นต่ำใน rules
    max_hours_per_month: int | None = None  # FR-A05
    adjacent_assignments: list[ConflictCheckAssignment] = []  # เวรวันท้ายเดือนก่อน/วันแรกเดือนถัดไป กันดึกต่อเช้าข้ามเดือน
    fatigue_scores: dict[str, float] = {}  # user_id -> score ล่าสุด (Soft Constraint วงจรปิด)
    holidays: list[date] = []  # วันหยุดราชการ ใช้กับ HOLIDAY_SHIFT_FAIRNESS (ว่าง = นับเฉพาะเสาร์-อาทิตย์)
    objective_weights: dict[str, float] = {}  # ผู้บริหารปรับได้ (PRD ขั้นที่ 2)
    time_limit_seconds: int = 60  # เกณฑ์ยอมรับ: ≤60s สำหรับ 80คน x 31วัน


class AssignmentExplanation(BaseModel):
    """AIP-01: Explainability — ทุกช่องต้องอธิบายได้"""

    user_id: str
    date: date
    shift_type_code: str
    reasons: list[str]
    change_impact_if_swapped: str | None = None


class InfeasibleReason(BaseModel):
    """AIP-01: กรณี Infeasible ต้องระบุเงื่อนไขที่ขัดแย้งกันอย่างชัดเจน (BP-01 EX-1)"""

    conflicting_rule_keys: list[str]
    explanation: str
    suggested_relaxations: list[str]


class QualityScore(BaseModel):
    fairness_index: float
    gini_coefficient: float  # เกณฑ์ยอมรับ ≤ 0.15
    predicted_total_ot_hours: float
    personal_preference_satisfaction_rate: float | None = None


class ScheduleSuggestResult(BaseModel):
    """FR-AI01: Output — ตารางเวร Draft พร้อมคำอธิบายเหตุผลรายช่อง"""

    status: str  # "FEASIBLE" | "INFEASIBLE" | "TIMEOUT_BEST_EFFORT"
    assignments: list[AssignmentExplanation] = []
    quality_score: QualityScore | None = None
    infeasible_reason: InfeasibleReason | None = None
    solve_time_seconds: float = 0.0


class ConflictCheckAssignment(BaseModel):
    """FR-A10: 1 ช่องของตารางที่กำลังตรวจ (มาจาก ScheduleAssignment ฝั่ง NestJS)"""

    assignment_id: str
    user_id: str
    date: date
    shift_type_code: str
    is_overtime: bool = False  # ใช้แยกชั่วโมงเวรปกติออกจาก OT


class ConflictCheckRequest(BaseModel):
    """
    FR-A10: Input ของ POST /ai/schedules/check-conflicts

    หมายเหตุ (ADR-0002): reuse ruleKey/parameters ชุดเดียวกับ ScheduleSuggestRequest
    เพื่อไม่ให้มีตรรกะกฎสองชุดที่ตีความต่างกัน — ต่างกันแค่ Mode (ตรวจของที่มีอยู่แล้ว
    เทียบกับค้นหาคำตอบใหม่)
    """

    hospital_id: str
    ward_id: str
    month: int = Field(ge=1, le=12)
    year: int
    assignments: list[ConflictCheckAssignment]
    support_user_ids: list[str] = []  # เจ้าหน้าที่ประจำแผนก ไม่นับในจำนวนคนขั้นต่ำ
    # เวรของคนเดียวกันช่วงวันก่อน/หลังเดือน ใช้นับเวรต่อเนื่องข้ามเดือนเท่านั้น
    adjacent_assignments: list[ConflictCheckAssignment] = []
    shift_types: list[dict[str, Any]]
    rules: list[SchedulingRule]
    approved_leaves: list[dict[str, Any]] = []


class ConflictLocation(BaseModel):
    """ตำแหน่งบน Grid ที่ต้องชี้ให้ผู้ใช้เห็น (AIP-01 + FR-A10 UI requirement)"""

    assignment_id: str | None = None
    user_id: str
    date: date
    shift_type_code: str | None = None


class ConflictViolation(BaseModel):
    rule_key: str
    message: str
    locations: list[ConflictLocation]


class ConflictCheckResult(BaseModel):
    """FR-A10: Output — รายการข้อขัดแย้งทั้งหมด พร้อมตำแหน่งชี้บน Grid"""

    is_valid: bool
    violations: list[ConflictViolation] = []
    warnings: list[ConflictViolation] = []  # กฎที่ตั้งเป็น "เตือน" ไม่ทำให้ is_valid เป็น False


class CensusDay(BaseModel):
    date: date
    adc: float = Field(ge=0)


class StaffingStandard(BaseModel):
    """FR-A05/A07: เกณฑ์อัตรากำลังของ Ward — ตั้งโดยผู้บริหาร รวมถึงระดับความเสี่ยงที่ยอมรับ (P50/P90)"""

    patients_per_nurse: dict[str, float]  # {"MORNING": 5, ...} ผู้ป่วยต่อพยาบาล 1 คนในเวรนั้น
    skill_mix: dict[str, float]  # {"RN": 60, "PN": 25, "NA": 15} รวมกัน 100
    min_per_shift: int = Field(default=1, ge=1)
    plan_level: str = "P50"

    @model_validator(mode="after")
    def _check(self) -> StaffingStandard:
        if not self.patients_per_nurse or any(v <= 0 for v in self.patients_per_nurse.values()):
            raise ValueError("patients_per_nurse ต้องมากกว่า 0 ทุกเวร")
        if set(self.skill_mix) != {"RN", "PN", "NA"} or abs(sum(self.skill_mix.values()) - 100) > 0.01:
            raise ValueError("skill_mix ต้องมี RN/PN/NA และรวมกันเท่ากับ 100")
        return self


class ForecastRequest(BaseModel):
    """FR-AI02: Input ของ POST /ai/forecast"""

    ward_id: str
    ward_type: str = "GENERAL"
    horizon_days: int = Field(default=60, ge=1, le=60)
    history: list[CensusDay]
    planned_admissions: dict[date, float] = {}
    holidays: list[date] = []
    standard: StaffingStandard


class ForecastPoint(BaseModel):
    date: date
    p50: float
    p90: float
    required: dict[str, dict[str, int]]  # {"MORNING": {"RN": 3, "PN": 1, "NA": 1}, ...}


class ForecastMetrics(BaseModel):
    """วัดย้อนหลังกับช่วงที่โมเดลไม่เคยเห็น — None = ข้อมูลไม่พอวัด"""

    history_days: int
    backtest_days: int
    mape: float | None
    baseline_mape: float | None
    p90_coverage: float | None
    target_mape: float


class ForecastResponse(BaseModel):
    ward_id: str
    model_version: str
    trained_through: date
    points: list[ForecastPoint]
    metrics: ForecastMetrics
    feature_importance: dict[str, float] = {}
    warnings: list[str] = []


class FatigueShift(BaseModel):
    """1 ช่วงเวลาทำงาน (เวลาท้องถิ่นของโรงพยาบาล)"""

    shift_date: date
    start: datetime
    end: datetime
    is_night: bool
    is_estimate: bool = False  # True = มาจากตารางแผน เพราะไม่มีข้อมูลลงเวลาจริง (BP-05 EX-1)


class FatiguePerson(BaseModel):
    user_id: str
    ward_type: str = "GENERAL"
    shifts: list[FatigueShift]


class FatigueBatchRequest(BaseModel):
    """FR-AI03: shifts ควรย้อนหลังอย่างน้อย 28 วันก่อน start_date"""

    start_date: date
    end_date: date
    people: list[FatiguePerson]
    weights: dict[str, float] | None = None
    thresholds: dict[str, dict[str, int]] | None = None


class FatigueFactors(BaseModel):
    hours_7d: float
    hours_14d: float
    hours_28d: float
    consecutive_night_shifts: int
    quick_return_count: int
    backward_rotation_count: int
    circadian_low_hours: float
    recovery_days: int


class FatigueScoreResult(BaseModel):
    user_id: str
    score_date: date
    score: int = Field(ge=0, le=100)
    factors: FatigueFactors
    causes: list[str]
    risk_level: str  # NORMAL | WARNING | CRITICAL
    is_estimate: bool = False
