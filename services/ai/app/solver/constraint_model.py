"""
FR-AI01 — Intelligent Shift Scheduling Engine (CP-SAT Solver)

หลักการสำคัญตาม PRD หัวข้อ 5.4.3:
  1. รับประกันความถูกต้อง — ไม่คืนคำตอบที่ละเมิด Hard Constraint เด็ดขาด
  2. ทุกการมอบหมายต้องอธิบายได้ (AIP-01)
  3. กรณี Infeasible ต้องระบุชุดเงื่อนไขที่ขัดแย้งกัน ไม่ใช่แค่ "จัดเวรไม่ได้"

หมายเหตุสำคัญ (ADR-0002): Constraint Model นี้เป็นโมเดลเดียวกันที่ FR-A10
(Conflict Check ใน MVP 1) ต้องใช้ตรวจตารางที่มนุษย์แก้มือด้วย — ห้ามมีตรรกะกฎ
สองชุดที่อาจขัดกันเอง ดู `check_conflicts()` ที่ reuse HardConstraintBuilder เดียวกัน
"""
from __future__ import annotations

import time
from collections import defaultdict
from datetime import date, datetime, timedelta
from datetime import time as clock_time
from itertools import pairwise
from typing import TYPE_CHECKING

from app.schemas import (
    AssignmentExplanation,
    ConflictCheckAssignment,
    ConflictCheckRequest,
    ConflictCheckResult,
    ConflictLocation,
    ConflictViolation,
    InfeasibleReason,
    QualityScore,
    ScheduleSuggestRequest,
    ScheduleSuggestResult,
)

if TYPE_CHECKING:
    from ortools.sat.python import cp_model

# MVP 2 Sprint 6: รายชื่อ Soft Constraint ที่โมเดลเป็น Objective Function จริงแล้ว
# (ต้องตรงกับ apps/api/src/common/constants/rule-keys.ts::SOFT_RULE_KEYS)
# PERSONAL_PREFERENCE ยังไม่มี Input ความต้องการส่วนบุคคลจริงจนกว่าจะถึง Sprint 21
# (ส่วนขยาย) จึงรับ ruleKey นี้ได้แต่ยังไม่มีผลต่อ Objective ในชั้นนี้
MODELED_SOFT_RULE_KEYS = {"NIGHT_SHIFT_FAIRNESS", "HOLIDAY_SHIFT_FAIRNESS", "SHIFT_PATTERN_CONTINUITY"}


def shift_hours(meta: dict) -> float:
    """คำนวณชั่วโมงของเวร 1 เวรจาก startTime/endTime (รองรับเวรข้ามเที่ยงคืน)
    — ตรรกะเดียวกับ apps/api/src/common/utils/shift-time.util.ts::computeShiftHours
    ต้องตรงกันเป๊ะ ๆ เพราะทั้งสองฝั่งคำนวณชั่วโมงทำงานจากข้อมูลเดียวกัน"""
    start_h, start_m = (int(p) for p in meta["startTime"].split(":"))
    end_h, end_m = (int(p) for p in meta["endTime"].split(":"))
    start_minutes = start_h * 60 + start_m
    end_minutes = end_h * 60 + end_m
    # เวรดึก 00:00-08:00 ตั้ง crossesMidnight=true ไว้บอกว่าเป็นเวรดึก แต่ยาว 8 ชม. ไม่ใช่ 32
    if end_minutes <= start_minutes:
        end_minutes += 24 * 60
    return (end_minutes - start_minutes) / 60


DEFAULT_MAX_CONSECUTIVE_SHIFTS = 3


def shift_window(meta: dict, d: date) -> tuple[datetime, datetime] | None:
    """เวลาจริงของเวรลงวันที่ d — ดึก 00:00-08:00 ที่ติดธงข้ามคืนคือเช้ามืดของวันถัดไป (ต่อจากเวรบ่าย)
    แบบเดียวกับ shiftWindow ใน overtime.calculator.ts คืน None ถ้าไม่มีเวลาเริ่ม/จบ"""
    if not meta.get("startTime") or not meta.get("endTime"):
        return None
    hour, minute = (int(p) for p in meta["startTime"].split(":"))
    start = datetime.combine(d, clock_time(hour, minute))
    end = start + timedelta(hours=shift_hours(meta))
    if meta.get("crossesMidnight") and end.date() == d:
        start, end = start + timedelta(days=1), end + timedelta(days=1)
    return start, end


def follows_directly(night: dict, following: dict, d: date) -> bool:
    """เวรของวันถัดไปเริ่มทันทีที่เวรดึกลงวันที่ d จบ (ไม่มีเวลาพัก)"""
    first, second = shift_window(night, d), shift_window(following, d + timedelta(days=1))
    return bool(first and second and second[0] <= first[1])


# เกณฑ์ชั่วโมงทำงานตามประกาศสภาการพยาบาล พ.ศ. 2569 (เริ่มใช้ 16 มี.ค. 2570 ตามฉบับที่ 2)
# parameters.mode = "BLOCK" บังคับ / อย่างอื่นคือเตือน: ตรวจแล้วแสดงแต่อนุมัติได้ และ AI พยายามเลี่ยง
HOUR_LIMIT_KEYS = ("MAX_HOURS_PER_DAY", "MAX_HOURS_PER_WEEK", "MAX_REGULAR_HOURS_PER_WEEK")
REST_KEY = "MIN_HOURS_BETWEEN_SHIFTS"
LONG_RUN_KEY = "MAX_CONSECUTIVE_LONG_DAYS"  # วันที่ทำงานตั้งแต่ 12 ชม. ติดกันได้ไม่เกินกี่วัน
LONG_DAY_HOURS = 12
LIMIT_PARAMETER = {**dict.fromkeys(HOUR_LIMIT_KEYS, "maxHours"), REST_KEY: "minHours", LONG_RUN_KEY: "maxDays"}


def work_hour_rules(rules: list) -> list[tuple[str, float, bool]]:
    """[(rule_key, จำนวนชั่วโมงหรือวัน, บังคับหรือไม่)]"""
    found = []
    for r in rules:
        if r.rule_type.value != "HARD" or r.rule_key not in LIMIT_PARAMETER:
            continue
        hours = r.parameters.get(LIMIT_PARAMETER[r.rule_key])
        if hours:
            found.append((r.rule_key, float(hours), r.parameters.get("mode") == "BLOCK"))
    return found


def coverage_segments(shift_by_code: dict[str, dict], target: str) -> list[set[str]]:
    """แบ่งเวร target เป็นช่วงเวลา แต่ละช่วงบอกว่าเวรไหนมีคนอยู่ครบช่วงนั้น
    เช่น เวรบ่าย 16-24 เมื่อมีเวร 12 ชม.: ช่วง 16-20 คือ {บ่าย, เช้า 12 ชม.} ช่วง 20-24 คือ {บ่าย, ดึก 12 ชม.}
    จำนวนคนของเวร = ช่วงที่มีคนน้อยที่สุด ถ้าใช้เวร 8 ชม. ที่ไม่ทับกันจะเท่ากับการนับตามรหัสเวรเดิม"""
    anchor = date(2000, 1, 1)
    windows = {sc: w for sc, meta in shift_by_code.items() if (w := shift_window(meta, anchor))}
    if target not in windows:
        return [{target}]
    start, end = windows[target]
    edges = sorted({start, end, *(t for w in windows.values() for t in w if start < t < end)})
    segments: list[set[str]] = []
    for a, b in pairwise(edges):
        codes = {sc for sc, (s, e) in windows.items() if s <= a and b <= e}
        if codes not in segments:
            segments.append(codes)
    return segments


def night_group(shift_by_code: dict[str, dict], code: str) -> set[str]:
    """กฎเวรดึกติดกันนับเวรดึกทุกแบบ (8 และ 12 ชม.) ต่อเนื่องกัน"""
    nights = {sc for sc, meta in shift_by_code.items() if meta.get("crossesMidnight")}
    return nights if code in nights else {code}


def week_start(d: date) -> date:
    """สัปดาห์นับจันทร์ถึงอาทิตย์ ตามวันที่ของช่องในตาราง"""
    return d - timedelta(days=d.weekday())


def rest_hours(first: tuple[datetime, datetime], second: tuple[datetime, datetime]) -> float:
    """เวลาพักระหว่างสองเวร ติดลบ = เวลาทับกัน (กฎ NO_DOUBLE_BOOKING ดูแลอยู่แล้ว)"""
    earlier, later = sorted((first, second))
    return (later[0] - earlier[1]).total_seconds() / 3600


def max_consecutive_shifts(rules: list) -> int:
    """กฎบังคับเสมอแม้ไม่มีแถวกฎ — แถวกฎใช้เปลี่ยนตัวเลขเท่านั้น"""
    limits = [
        int(r.parameters.get("maxShifts") or DEFAULT_MAX_CONSECUTIVE_SHIFTS)
        for r in rules
        if r.rule_type.value == "HARD" and r.rule_key == "MAX_CONSECUTIVE_SHIFTS"
    ]
    return min(limits, default=DEFAULT_MAX_CONSECUTIVE_SHIFTS)


class HardConstraintBuilder:
    """
    สร้าง Hard Constraint ทั้งหมดบน CP-SAT model พร้อมผูก Assumption Literal
    ต่อกฎแต่ละข้อ เพื่อให้วินิจฉัย Infeasibility ได้ว่าขัดกันที่กฎใด
    (ortools รองรับผ่าน AddAssumptions + SufficientAssumptionsForInfeasibility)
    """

    def __init__(self, model: cp_model.CpModel, request: ScheduleSuggestRequest):
        self.model = model
        self.request = request
        self.days = self._month_days(request.year, request.month)
        self.users = [s.user_id for s in request.staff]
        self.user_level = {s.user_id: s.position_level for s in request.staff}
        # เวรที่ตรึงไว้ต้องมีตัวแปรเสมอ แม้ไม่ได้เลือกให้ AI ใช้
        usable = {*request.allowed_shift_codes, *(a.shift_type_code for a in request.fixed_assignments)} if request.allowed_shift_codes else None
        self.shift_codes = [s["code"] for s in request.shift_types if usable is None or s["code"] in usable]
        self.shift_by_code = {s["code"]: s for s in request.shift_types}

        # x[(user, day, shift)] = 1 ถ้ามอบหมายเวรนั้น
        self.x: dict[tuple[str, date, str], cp_model.IntVar] = {}
        for u in self.users:
            for d in self.days:
                for sc in self.shift_codes:
                    self.x[(u, d, sc)] = model.NewBoolVar(f"x_{u}_{d}_{sc}")

        # Assumption literals: index ของ assumption_lit (lit.Index()) -> (rule_key, human explanation)
        #
        # หมายเหตุสำคัญ (ortools >= 9.12): เดิม key ของ dict นี้คือตัว IntVar object เอง
        # แต่ตั้งแต่ ortools 9.12 เป็นต้นไป IntVar override `__eq__` ไว้สร้าง constraint
        # expression (เช่น `model.Add(v1 == v2)`) ทำให้ Python ถือว่า IntVar unhashable
        # โดยอัตโนมัติ (นิยาม __eq__ โดยไม่นิยาม __hash__) — ใช้เป็น dict key ตรง ๆ ไม่ได้อีกแล้ว
        # จึงเปลี่ยนมาคีย์ด้วย lit.Index() (int, คงที่ตลอดอายุของ lit) แทน และเก็บ list ของ
        # literal object จริงแยกไว้ใน assumption_lits สำหรับส่งให้ model.AddAssumptions()
        self.assumptions: dict[int, tuple[str, str]] = {}
        self.assumption_lits: list[cp_model.IntVar] = []
        # ค่าปรับของกฎที่ตั้งเป็น "เตือน" [(ตัวแปร, น้ำหนัก)]
        self.warning_terms: list[tuple[cp_model.IntVar, int]] = []

        # MVP 2 Sprint 8: Incremental Re-solve — วันนอก resolve_window ถูกตรึงตาม
        # fixed_assignments ทั้งหมด (ทั้งที่มีเวรและวันว่าง) ส่วนในหน้าต่างปล่อยให้ Solver
        # ค้นหาใหม่ได้เต็มที่ตามปกติ
        self.resolve_window = request.resolve_window
        self.fixed_by_user_date: dict[tuple[str, date], set[str]] = defaultdict(set)
        for fa in request.fixed_assignments:
            self.fixed_by_user_date[(fa.user_id, fa.date)].add(fa.shift_type_code)

    def _pinned(self, u: str, d: date, sc: str) -> bool:
        kept = not self._in_resolve_window(d) or self.request.keep_assigned_in_window
        return self.resolve_window is not None and kept and sc in self.fixed_by_user_date.get((u, d), ())

    def max_shifts_on(self, u: str, d: date) -> int:
        """AI จัดให้วันละ 1 เวรเสมอ ยกเว้นวันที่หัวหน้าพยาบาลเพิ่มเวรเองไว้แล้วและถูกตรึง"""
        pinned = self.resolve_window is not None and (
            not self._in_resolve_window(d) or self.request.keep_assigned_in_window
        )
        return max(1, len(self.fixed_by_user_date.get((u, d), ()))) if pinned else 1

    def _in_resolve_window(self, d: date) -> bool:
        """คืนค่า True ถ้าวันนี้เป็นวันที่ Solver ค้นหาใหม่ได้ (ไม่ได้ถูกตรึง)
        ถ้าไม่มี resolve_window เลย = จัดใหม่ทั้งเดือน ทุกวันถือเป็น "ในหน้าต่าง" """
        if self.resolve_window is None:
            return True
        return self.resolve_window.start_date <= d <= self.resolve_window.end_date

    def add_fixed_assignment_pins(self) -> None:
        """Hard: ตรึงเวรทุกวันนอก resolve_window ให้ตรงกับตารางเดิมเป๊ะ ๆ (Sprint 8)
        ผูกผ่าน Assumption Literal เหมือน Hard Constraint อื่นทุกตัว (ไม่ใช้ model.Add ตรง ๆ)
        เพื่อให้ SufficientAssumptionsForInfeasibility() วินิจฉัยได้ว่า "ตารางเดิมที่ตรึงไว้"
        เป็นสาเหตุของ Infeasible หรือไม่ — ตรงตาม AIP-01 ที่ต้องระบุเหตุผลได้ 100% แม้ในโหมด
        Incremental Re-solve ซึ่งมีเงื่อนไขพิเศษเพิ่มจากโหมดจัดใหม่ทั้งเดือนปกติ"""
        if self.resolve_window is None:
            return
        for u in self.users:
            for d in self.days:
                fixed_codes = self.fixed_by_user_date.get((u, d), set())
                fixed_label = ", ".join(sorted(fixed_codes))
                if self._in_resolve_window(d):
                    if self.request.keep_assigned_in_window and fixed_codes:
                        lit = self._assume("FIXED_ASSIGNMENT_PIN", f"{u} มีเวรเดิม '{fixed_label}' วันที่ {d.isoformat()} ที่ต้องคงไว้")
                        for sc in fixed_codes:
                            self.model.Add(self.x[(u, d, sc)] == 1).OnlyEnforceIf(lit)
                    continue
                lit = self._assume(
                    "FIXED_ASSIGNMENT_PIN",
                    f"{u} มีเวรเดิม '{fixed_label or 'วันว่าง'}' ที่ถูกตรึงไว้ในวันที่ {d.isoformat()} "
                    "(อยู่นอกช่วงที่ให้ Solver จัดใหม่)",
                )
                for sc in self.shift_codes:
                    self.model.Add(self.x[(u, d, sc)] == (1 if sc in fixed_codes else 0)).OnlyEnforceIf(lit)

    def add_replacement_cap(self) -> None:
        """หาคนแทน: จำนวนคนต่อเวรในช่วงนั้นต้องไม่เกินของเดิม ไม่เช่นนั้นเป้าหมายกระจายงานจะดึงคนเข้ามาเกินจำเป็น"""
        if not self.request.keep_assigned_in_window:
            return
        planned = {(n.date, n.shift_type_code): n.rn + n.pn + n.na for n in self.request.required_fte}
        for d in self.days:
            if self._in_resolve_window(d):
                for sc in self.shift_codes:
                    self.model.Add(sum(self.x[(u, d, sc)] for u in self.users) <= planned.get((d, sc), 0))

    @staticmethod
    def _month_days(year: int, month: int) -> list[date]:
        d = date(year, month, 1)
        days = []
        while d.month == month:
            days.append(d)
            d += timedelta(days=1)
        return days

    def _assume(self, rule_key: str, explanation: str) -> cp_model.IntVar:
        lit = self.model.NewBoolVar(f"assume_{rule_key}_{len(self.assumption_lits)}")
        self.assumption_lits.append(lit)
        self.assumptions[lit.Index()] = (rule_key, explanation)
        return lit

    def add_no_double_booking(self) -> None:
        """Hard: ห้ามมอบหมายเวรซ้อนทับในวันเดียวกัน (ห้ามละเมิดเด็ดขาด)"""
        for u in self.users:
            for d in self.days:
                limit = self.max_shifts_on(u, d)
                lit = self._assume(
                    "NO_DOUBLE_BOOKING",
                    f"{u} ต้องไม่ได้รับมอบหมายมากกว่า {limit} เวรในวันที่ {d.isoformat()}",
                )
                self.model.Add(sum(self.x[(u, d, sc)] for sc in self.shift_codes) <= limit).OnlyEnforceIf(lit)

    def add_max_consecutive_shifts(self) -> None:
        """Hard: เวรต่อเนื่องไม่พักไม่เกินเกณฑ์ (ruleKey = MAX_CONSECUTIVE_SHIFTS ไม่มีแถวกฎ = 3)
        AI เองจัดวันละเวร จึงเกินได้เฉพาะคนที่มีวันขึ้นหลายเวรตรึงไว้"""
        limit = max_consecutive_shifts(self.request.rules)
        slots = [(d, sc, shift_window(meta, d)) for d in self.days for sc, meta in self.shift_by_code.items()]
        timed = [(d, sc, w) for d, sc, w in slots if w]
        by_start: dict[datetime, list] = defaultdict(list)
        for slot in timed:
            by_start[slot[2][0]].append(slot)
        chains = [[slot] for slot in timed]
        for _ in range(limit):
            chains = [[*c, nxt] for c in chains for nxt in by_start.get(c[-1][2][1], [])]
        for u in self.users:
            if limit > 1 and all(self.max_shifts_on(u, d) == 1 for d in self.days):
                continue
            for chain in chains:
                # ตารางเดิมที่เกินอยู่แล้วไม่ใช่เรื่องที่ตัวจัดเวรแก้ได้ ปล่อยให้การตรวจกฎเป็นผู้รายงาน
                if all(sc in self.fixed_by_user_date.get((u, d), ()) for d, sc, _ in chain):
                    continue
                lit = self._assume(
                    "MAX_CONSECUTIVE_SHIFTS",
                    f"{u} ต้องไม่ขึ้นเวรต่อเนื่องเกิน {limit} เวร (เริ่มวันที่ {chain[0][0].isoformat()})",
                )
                self.model.Add(sum(self.x[(u, d, sc)] for d, sc, _ in chain) <= limit).OnlyEnforceIf(lit)

    def add_approved_leave_block(self) -> None:
        """Hard: วันลาที่อนุมัติแล้วห้ามมอบหมายเวรทับ (PRD หัวข้อ 4.3 ขั้นตอนที่ 3)"""
        for leave in self.request.approved_leaves:
            u = leave["user_id"]
            start = date.fromisoformat(leave["start_date"])
            end = date.fromisoformat(leave["end_date"])
            d = start
            while d <= end:
                if (u, d) in {(uu, dd) for uu in [u] for dd in self.days}:
                    lit = self._assume(
                        "APPROVED_LEAVE_BLOCK",
                        f"{u} อยู่ระหว่างลาที่อนุมัติแล้ว {start.isoformat()}–{end.isoformat()}",
                    )
                    for sc in self.shift_codes:
                        if (u, d, sc) in self.x:
                            self.model.Add(self.x[(u, d, sc)] == 0).OnlyEnforceIf(lit)
                d += timedelta(days=1)

    def add_min_staff_per_shift(self) -> None:
        """
        Hard: จำนวนบุคลากรขั้นต่ำต่อเวร (Nurse-to-Patient Ratio แปลงเป็น FTE แล้ว)
        อ่านจาก rule ruleKey = "MIN_STAFF_PER_SHIFT" parameters {"shiftCode":"NIGHT","min":3}
        (กำลังคนจากการคาดการณ์แยกอยู่ที่ add_forecast_demand — ใช้พร้อมกันได้ ค่าที่สูงกว่ามีผล)
        """
        for rule in self.request.rules:
            if rule.rule_type.value != "HARD" or rule.rule_key != "MIN_STAFF_PER_SHIFT":
                continue
            shift_code = rule.parameters.get("shiftCode")
            min_count = rule.parameters.get("min", 0)
            segments = self._segments(shift_code)
            if not segments:
                continue
            for d in self.days:
                lit = self._assume(
                    "MIN_STAFF_PER_SHIFT",
                    f"เวร {shift_code} วันที่ {d.isoformat()} ต้องมีบุคลากรอย่างน้อย {min_count} คน",
                )
                for codes in segments:
                    self.model.Add(sum(self.x[(u, d, sc)] for u in self.users for sc in codes) >= min_count).OnlyEnforceIf(lit)

    def _segments(self, shift_code: str) -> list[list[str]]:
        """ช่วงเวลาของเวรนี้ เหลือเฉพาะเวรที่ใช้จัดได้ (ว่าง = ไม่มีเวรใดครอบช่วงเวลานี้เลย)"""
        if shift_code not in self.shift_by_code:
            return []
        found: list[list[str]] = []
        for segment in coverage_segments(self.shift_by_code, shift_code):
            codes = [sc for sc in self.shift_codes if sc in segment]
            if codes not in found:
                found.append(codes)
        return found if any(found) else []

    def add_forecast_demand(self) -> None:
        """Hard (FR-AI02 ขั้นที่ 4): กำลังคนที่คาดการณ์แยกระดับ — ระดับสูงกว่าทำแทนได้ (RN แทน PN/NA, PN แทน NA)"""
        for need in self.request.required_fte:
            d, sc = need.date, need.shift_type_code
            if sc not in self.shift_by_code or d not in self.days or not self._in_resolve_window(d):
                continue
            # หาคนแทนผู้ลาต้องได้เวรเดียวกันเป๊ะ ไม่นับเวรอื่นที่เวลาทับกัน
            segments = [[sc]] if self.request.keep_assigned_in_window else self._segments(sc)
            for levels, count, label in (
                (("RN",), need.rn, "RN"),
                (("RN", "PN"), need.rn + need.pn, "RN+PN"),
                (("RN", "PN", "NA"), need.rn + need.pn + need.na, "รวมทุกระดับ"),
            ):
                if count <= 0:
                    continue
                lit = self._assume(
                    "FORECAST_DEMAND", f"เวร {sc} วันที่ {d.isoformat()} คาดว่าต้องใช้ {label} อย่างน้อย {count} คน"
                )
                people = [u for u in self.users if self.user_level[u] in levels]
                for codes in segments:
                    self.model.Add(sum(self.x[(u, d, c)] for u in people for c in codes) >= count).OnlyEnforceIf(lit)

    def add_max_monthly_hours(self) -> None:
        """Hard (FR-A05): ชั่วโมงสูงสุดต่อเดือนที่ตั้งไว้ระดับโรงพยาบาล"""
        limit = self.request.max_hours_per_month
        if not limit:
            return
        minutes = {sc: round(shift_hours(meta) * 60) for sc, meta in self.shift_by_code.items()}
        for u in self.users:
            lit = self._assume("MAX_HOURS_PER_MONTH", f"{u} ต้องทำงานไม่เกิน {limit} ชั่วโมงต่อเดือน")
            self.model.Add(
                sum(self.x[(u, d, sc)] * minutes[sc] for d in self.days for sc in self.shift_codes) <= limit * 60
            ).OnlyEnforceIf(lit)

    def add_max_consecutive_shift_type(self) -> None:
        """Hard: จำนวนเวรดึกติดต่อกันไม่เกินเกณฑ์ (ruleKey = MAX_CONSECUTIVE_NIGHT_SHIFTS)"""
        for rule in self.request.rules:
            if rule.rule_type.value != "HARD" or rule.rule_key != "MAX_CONSECUTIVE_NIGHT_SHIFTS":
                continue
            max_days = rule.parameters.get("maxConsecutiveDays", 3)
            shift_code = rule.parameters.get("shiftCode", "NIGHT")
            codes = night_group(self.shift_by_code, shift_code) & set(self.shift_codes)
            if not codes:
                continue
            for u in self.users:
                for i in range(len(self.days) - max_days):
                    window = self.days[i : i + max_days + 1]
                    vars_in_window = [self.x[(u, d, sc)] for d in window for sc in sorted(codes)]
                    lit = self._assume(
                        "MAX_CONSECUTIVE_NIGHT_SHIFTS",
                        f"{u} ต้องไม่ขึ้นเวร {shift_code} ติดต่อกันเกิน {max_days} วัน "
                        f"(หน้าต่าง {window[0].isoformat()}–{window[-1].isoformat()})",
                    )
                    self.model.Add(sum(vars_in_window) <= max_days).OnlyEnforceIf(lit)

    def add_min_rest_between_shifts(self) -> None:
        """
        Hard: ห้าม Quick Return — เวรดึก (จบ 08:00) ต่อด้วยเวรเช้าวันถัดไป (เริ่ม 08:00) ถือว่า
        พักไม่ครบเกณฑ์ขั้นต่ำ (ruleKey = MIN_REST_HOURS)
        ไม่มีแถวกฎก็ยังห้ามเวรที่เริ่มทันทีเมื่อเวรดึกจบ (ดึกต่อเช้า)
        """
        night_codes = [sc for sc, meta in self.shift_by_code.items() if meta.get("crossesMidnight")]
        morning_codes = [sc for sc, meta in self.shift_by_code.items() if not meta.get("crossesMidnight")]
        has_rule = any(r.rule_key == "MIN_REST_HOURS" and r.rule_type.value == "HARD" for r in self.request.rules)

        for u in self.users:
            for i, d in enumerate(self.days[:-1]):
                next_day = self.days[i + 1]
                for nc in night_codes:
                    for mc in morning_codes:
                        if (u, d, nc) not in self.x or (u, next_day, mc) not in self.x:
                            continue
                        if not has_rule and not follows_directly(self.shift_by_code[nc], self.shift_by_code[mc], d):
                            continue
                        # ตารางเดิมที่ตรึงไว้ผิดอยู่แล้ว ตัวจัดเวรแก้ไม่ได้ ปล่อยให้การตรวจกฎเป็นผู้รายงาน
                        if not has_rule and self._pinned(u, d, nc) and self._pinned(u, next_day, mc):
                            continue
                        lit = self._assume(
                            "MIN_REST_HOURS",
                            f"{u} ขึ้นเวร {nc} วันที่ {d.isoformat()} แล้วต้องไม่ขึ้นเวร {mc} "
                            f"วันที่ {next_day.isoformat()} ทันที (พักไม่ครบเกณฑ์ขั้นต่ำ)",
                        )
                        self.model.Add(self.x[(u, d, nc)] + self.x[(u, next_day, mc)] <= 1).OnlyEnforceIf(lit)

    def add_rest_across_months(self) -> None:
        """Hard: ดึกต่อเช้าข้ามเดือน — วันแรกและวันสุดท้ายของเดือนต้องดูเวรของเดือนข้างเคียงด้วย"""
        for a in self.request.adjacent_assignments:
            outer = self.shift_by_code.get(a.shift_type_code)
            if a.user_id not in self.user_level or not outer:
                continue
            for day, step in ((self.days[0], -1), (self.days[-1], 1)):
                if a.date != day + timedelta(days=step):
                    continue
                for sc, meta in self.shift_by_code.items():
                    night, following, on = (outer, meta, a.date) if step == -1 else (meta, outer, day)
                    if not night.get("crossesMidnight") or following.get("crossesMidnight"):
                        continue
                    if sc not in self.shift_codes or self._pinned(a.user_id, day, sc) or not follows_directly(night, following, on):
                        continue
                    lit = self._assume("MIN_REST_HOURS", f"{a.user_id} ต้องไม่ขึ้นเวรเช้าต่อจากเวรดึกข้ามเดือน (วันที่ {day.isoformat()})")
                    self.model.Add(self.x[(a.user_id, day, sc)] == 0).OnlyEnforceIf(lit)

    def add_work_hour_limits(self) -> None:
        """ชั่วโมงต่อวัน ต่อสัปดาห์ และเวลาพักระหว่างเวร: บังคับเป็น Hard ส่วนเตือนเป็นค่าปรับใน objective
        เวรที่ถูกตรึงไว้และเกินเกณฑ์อยู่แล้ว ตัวจัดเวรแก้ไม่ได้ จึงแค่ห้ามเพิ่ม"""
        active = work_hour_rules(self.request.rules)
        if not active:
            return
        hours = {sc: shift_hours(meta) for sc, meta in self.shift_by_code.items()}
        overtime = {(a.user_id, a.date, a.shift_type_code) for a in self.request.fixed_assignments if a.is_overtime}
        adjacent: dict[str, list] = defaultdict(list)
        for a in self.request.adjacent_assignments:
            if a.user_id in self.user_level and a.shift_type_code in hours:
                adjacent[a.user_id].append(a)

        for key, limit, block in active:
            if key == REST_KEY:
                self._add_rest_hours(limit, block, adjacent)
                continue
            if key == LONG_RUN_KEY:
                self._add_long_runs(int(limit), block, hours, adjacent)
                continue
            per_day = key == "MAX_HOURS_PER_DAY"
            regular_only = key == "MAX_REGULAR_HOURS_PER_WEEK"
            periods: dict[date, list[date]] = defaultdict(list)
            for d in self.days:
                periods[d if per_day else week_start(d)].append(d)
            for u in self.users:
                for start, days in periods.items():
                    cells = [
                        (d, sc)
                        for d in days
                        for sc in self.shift_codes
                        if not (regular_only and self._pinned(u, d, sc) and (u, d, sc) in overtime)
                    ]
                    # หน่วยนาที เพราะตัวแปรของ CP-SAT เป็นจำนวนเต็ม
                    outside = 0 if per_day else sum(
                        round(hours[a.shift_type_code] * 60)
                        for a in adjacent[u]
                        if week_start(a.date) == start and not (regular_only and a.is_overtime)
                    )
                    fixed = outside + sum(round(hours[sc] * 60) for d, sc in cells if self._pinned(u, d, sc))
                    allowed = max(round(limit * 60), fixed)
                    total = outside + sum(self.x[(u, d, sc)] * round(hours[sc] * 60) for d, sc in cells)
                    most = outside + sum(max(hours.values()) * 60 * self.max_shifts_on(u, d) for d in days)
                    if most <= allowed:
                        continue
                    if block:
                        unit = "วันที่" if per_day else "สัปดาห์ที่เริ่ม"
                        lit = self._assume(key, f"{u} ทำงานได้ไม่เกิน {limit:g} ชั่วโมงใน{unit} {start.isoformat()}")
                        self.model.Add(total <= allowed).OnlyEnforceIf(lit)
                    else:
                        over = self.model.NewIntVar(0, int(most), f"over_{key}_{u}_{start}")
                        self.model.Add(over * 60 >= total - allowed)
                        self.warning_terms.append((over, 2))

    def _add_long_runs(self, max_days: int, block: bool, hours: dict[str, float], adjacent: dict[str, list]) -> None:
        long_codes = [sc for sc in self.shift_codes if hours[sc] >= LONG_DAY_HOURS]
        if not long_codes:
            return
        for u in self.users:
            outside = {a.date for a in adjacent[u] if hours[a.shift_type_code] >= LONG_DAY_HOURS}
            for i in range(-max_days, len(self.days)):
                window = [self.days[0] + timedelta(days=i + k) for k in range(max_days + 1)]
                inside = [d for d in window if self.days[0] <= d <= self.days[-1]]
                before = sum(d in outside for d in window)
                fixed = before + sum(self._pinned(u, d, sc) for d in inside for sc in long_codes)
                if before + len(inside) <= max_days:
                    continue
                allowed = max(max_days, fixed)
                total = before + sum(self.x[(u, d, sc)] for d in inside for sc in long_codes)
                if block:
                    lit = self._assume(LONG_RUN_KEY, f"{u} ทำงานวันละ {LONG_DAY_HOURS} ชั่วโมงติดกันได้ไม่เกิน {max_days} วัน (ช่วง {window[0].isoformat()}–{window[-1].isoformat()})")
                    self.model.Add(total <= allowed).OnlyEnforceIf(lit)
                else:
                    over = self.model.NewBoolVar(f"long_{u}_{window[0]}")
                    self.model.Add(total <= allowed + over)
                    self.warning_terms.append((over, 10))

    def _add_rest_hours(self, minimum: float, block: bool, adjacent: dict[str, list]) -> None:
        base = self.days[0]
        windows = {(sc, k): shift_window(meta, base + timedelta(days=k)) for sc, meta in self.shift_by_code.items() for k in range(3)}

        def too_close(a: str, b: str, gap_days: int) -> bool:
            first, second = windows[(a, 0)], windows[(b, gap_days)]
            return bool(first and second and 0 <= rest_hours(first, second) < minimum)

        pairs = [(a, b, k) for k in range(3) for a in self.shift_codes for b in self.shift_codes if (k or a < b) and too_close(a, b, k)]
        for u in self.users:
            for i, d in enumerate(self.days):
                for a, b, k in pairs:
                    if i + k >= len(self.days) or (k == 0 and self.max_shifts_on(u, d) == 1):
                        continue
                    later = self.days[i + k]
                    if self._pinned(u, d, a) and self._pinned(u, later, b):
                        continue
                    both = self.x[(u, d, a)] + self.x[(u, later, b)]
                    if block:
                        lit = self._assume(REST_KEY, f"{u} ต้องพักอย่างน้อย {minimum:g} ชั่วโมงระหว่าง เวร {a} วันที่ {d.isoformat()} กับ เวร {b} วันที่ {later.isoformat()}")
                        self.model.Add(both <= 1).OnlyEnforceIf(lit)
                    else:
                        short = self.model.NewBoolVar(f"rest_{u}_{d}_{a}_{b}_{k}")
                        self.model.Add(short >= both - 1)
                        self.warning_terms.append((short, 10))
            for other in adjacent[u]:
                for d in self.days:
                    k = (d - other.date).days
                    if abs(k) > 2:
                        continue
                    for sc in self.shift_codes:
                        near = too_close(other.shift_type_code, sc, k) if k > 0 else too_close(sc, other.shift_type_code, -k)
                        if not near or self._pinned(u, d, sc):
                            continue
                        if block:
                            lit = self._assume(REST_KEY, f"{u} ต้องพักอย่างน้อย {minimum:g} ชั่วโมงจากเวรของเดือนข้างเคียง (วันที่ {d.isoformat()})")
                            self.model.Add(self.x[(u, d, sc)] == 0).OnlyEnforceIf(lit)
                        else:
                            self.warning_terms.append((self.x[(u, d, sc)], 10))

    def build_all(self) -> None:
        self.add_no_double_booking()
        self.add_approved_leave_block()
        self.add_min_staff_per_shift()
        self.add_forecast_demand()
        self.add_max_monthly_hours()
        self.add_max_consecutive_shift_type()
        self.add_min_rest_between_shifts()
        self.add_rest_across_months()
        self.add_max_consecutive_shifts()
        self.add_work_hour_limits()
        self.add_fixed_assignment_pins()
        self.add_replacement_cap()


def _night_shift_counts(builder: HardConstraintBuilder, solver: cp_model.CpSolver) -> dict[str, int]:
    night_codes = [sc for sc, meta in builder.shift_by_code.items() if meta.get("crossesMidnight")]
    counts: dict[str, int] = {u: 0 for u in builder.users}
    for u in builder.users:
        for d in builder.days:
            for nc in night_codes:
                if (u, d, nc) in builder.x and solver.Value(builder.x[(u, d, nc)]):
                    counts[u] += 1
    return counts


def _gini(values: list[int]) -> float:
    if not values or sum(values) == 0:
        return 0.0
    sorted_v = sorted(values)
    n = len(sorted_v)
    cum = sum((i + 1) * v for i, v in enumerate(sorted_v))
    return (2 * cum) / (n * sum(sorted_v)) - (n + 1) / n


def _add_spread_var(model: cp_model.CpModel, counts: list, upper_bound: int, name: str):
    """ตัวแปร max-min ของลิสต์ตัวแปรจำนวนเต็ม — ใช้เป็น Proxy ความเป็นธรรม (ยิ่งน้อยยิ่งเท่ากัน)"""
    mx = model.NewIntVar(0, upper_bound, f"max_{name}")
    mn = model.NewIntVar(0, upper_bound, f"min_{name}")
    model.AddMaxEquality(mx, counts)
    model.AddMinEquality(mn, counts)
    return mx - mn


def _build_pattern_transitions(model: cp_model.CpModel, builder: HardConstraintBuilder) -> list:
    """MVP 2 Sprint 6 (SHIFT_PATTERN_CONTINUITY): นับจำนวนครั้งที่บุคคลเปลี่ยนประเภทเวรระหว่าง
    วันทำงานที่ติดกัน (ทั้งคู่มีเวร แต่คนละประเภท) เป็น Proxy ของ "ความต่อเนื่องของรูปแบบเวร" —
    PRD ไม่ได้กำหนดสูตรไว้ชัดเจน จึงเลือกตีความแบบนี้: การสลับ เช้า/บ่าย/ดึก ไปมาวันเว้นวันถือว่า
    ต่อเนื่องน้อยกว่าการขึ้นเวรประเภทเดียวกันติดกันหลายวัน (ไม่นับวันหยุดเป็นการเปลี่ยนรูปแบบ)"""
    transitions = []
    for u in builder.users:
        for d_prev, d_cur in zip(builder.days, builder.days[1:]):
            # ค่านี้ถูก Minimize จึงบังคับทางเดียวพอ: คนละประเภทเวรสองวันติด -> ต้องนับ 1
            transition = model.NewBoolVar(f"transition_{u}_{d_cur}")
            for a in builder.shift_codes:
                others = [builder.x[(u, d_cur, b)] for b in builder.shift_codes if b != a]
                if builder.max_shifts_on(u, d_cur) > 1:
                    for other in others:
                        model.Add(transition >= builder.x[(u, d_prev, a)] + other - 1)
                elif others:
                    model.Add(transition >= builder.x[(u, d_prev, a)] + sum(others) - 1)
            transitions.append(transition)
    return transitions


def _build_soft_objective(model: cp_model.CpModel, builder: HardConstraintBuilder, request: ScheduleSuggestRequest) -> None:
    """MVP 2 Sprint 6: Objective Function แบบถ่วงน้ำหนักจาก Soft SchedulingRule จริงที่ส่งมา
    (ก่อนหน้านี้ scaffold เดิมมีแค่ fairness เวรดึกแบบ hardcode ไม่ผ่านน้ำหนักจาก rule.weight เลย)
    รองรับ ruleKey ใน MODELED_SOFT_RULE_KEYS — PERSONAL_PREFERENCE รับไว้แต่ยังไม่มีผลเพราะยังไม่มี
    Input ความต้องการส่วนบุคคลจริงจนกว่าจะถึง Sprint 21 (ส่วนขยาย)"""
    terms = []  # list[(LinearExpr, int weight)]
    # เพดานจำนวนเวรต่อคน เผื่อวันที่ถูกตรึงไว้หลายเวร
    extra = max((sum(builder.max_shifts_on(u, d) - 1 for d in builder.days) for u in builder.users), default=0)
    night_codes = [sc for sc in builder.shift_codes if builder.shift_by_code[sc].get("crossesMidnight")]
    public_holidays = set(request.holidays)
    holiday_days = [d for d in builder.days if d.weekday() >= 5 or d in public_holidays]

    for rule in request.rules:
        if rule.rule_type.value != "SOFT" or rule.rule_key not in MODELED_SOFT_RULE_KEYS:
            continue
        weight = max(1, round(rule.weight or 1))

        if rule.rule_key == "NIGHT_SHIFT_FAIRNESS" and night_codes:
            counts = [
                sum(builder.x[(u, d, nc)] for d in builder.days for nc in night_codes if (u, d, nc) in builder.x)
                for u in builder.users
            ]
            if counts:
                terms.append((_add_spread_var(model, counts, len(builder.days) + extra, "night_fair"), weight))

        elif rule.rule_key == "HOLIDAY_SHIFT_FAIRNESS" and holiday_days:
            counts = [
                sum(
                    builder.x[(u, d, sc)]
                    for d in holiday_days
                    for sc in builder.shift_codes
                    if (u, d, sc) in builder.x
                )
                for u in builder.users
            ]
            if counts:
                terms.append((_add_spread_var(model, counts, len(holiday_days) + extra, "holiday_fair"), weight))

        elif rule.rule_key == "SHIFT_PATTERN_CONTINUITY":
            transitions = _build_pattern_transitions(model, builder)
            if transitions:
                terms.append((sum(transitions), weight))

    terms.extend(_fatigue_terms(builder, request.fatigue_scores, night_codes))
    terms.extend(builder.warning_terms)

    # รู้จำนวนคนที่ต้องใช้จากผลคาดการณ์ หรือจากกฎขั้นต่ำที่ตั้งครบทุกเวร
    staffed = {
        r.parameters.get("shiftCode") for r in request.rules if r.rule_type.value == "HARD" and r.rule_key == "MIN_STAFF_PER_SHIFT"
    }
    # เวร 12 ชม. ไม่ต้องมีกฎของตัวเอง ถ้าเวลาของมันอยู่ในเวรที่มีกฎแล้ว
    covered = {sc for code in staffed if code in builder.shift_by_code for seg in coverage_segments(builder.shift_by_code, code) for sc in seg}
    if request.required_fte or covered >= set(builder.shift_codes):
        # เมื่อรู้กำลังคนที่ต้องใช้แล้ว ไม่จัดคนเกินจำเป็น และกระจายจำนวนเวรให้ใกล้กัน
        # (ไม่รวมผู้ที่กำลังได้รับการผ่อนเวร ไม่เช่นนั้นสองเงื่อนไขจะหักล้างกัน)
        relieved = {u for u, v in request.fatigue_scores.items() if v >= FATIGUE_RELIEF_SCORE}
        # จัดเวรสั้นและยาวปนกันต้องเทียบเป็นชั่วโมง (หน่วยละ 4 ชม.) ถ้ายาวเท่ากันหมดนับเป็นเวร
        lengths = {sc: shift_hours(builder.shift_by_code[sc]) for sc in builder.shift_codes if builder.shift_by_code[sc].get("startTime")}
        mixed = len(set(lengths.values())) > 1
        unit = {sc: max(1, round(lengths[sc] / 4)) if mixed and sc in lengths else 1 for sc in builder.shift_codes}
        largest = max(unit.values())
        totals = {u: sum(builder.x[(u, d, sc)] * unit[sc] for d in builder.days for sc in builder.shift_codes) for u in builder.users}
        balanced = [t for u, t in totals.items() if u not in relieved]
        terms.append((sum(totals.values()), 1))
        if len(balanced) > 1:
            terms.append((_add_spread_var(model, balanced, (len(builder.days) + extra) * largest, "workload"), 5))

    if terms:
        model.Minimize(sum(expr * w for expr, w in terms))


FATIGUE_RELIEF_SCORE = 50  # คะแนนตั้งแต่ระดับนี้จึงเริ่มผ่อนเวร
FATIGUE_RELIEF_DAYS = 14


def _fatigue_terms(builder: HardConstraintBuilder, scores: dict[str, float], night_codes: list[str]) -> list:
    """FR-AI03 ขั้นที่ 3 / BP-05 ขั้นที่ 5 (ปิดวงจร): ผู้ที่สิ้นเดือนก่อนคะแนนสูง ให้เลี่ยงเวรดึกและ
    ลดจำนวนเวรช่วงต้นเดือน เป็น Soft เท่านั้น — ถ้าคนไม่พอยังจัดให้ได้"""
    terms = []
    first_days = builder.days[:FATIGUE_RELIEF_DAYS]
    for u in builder.users:
        score = scores.get(u, 0)
        if score < FATIGUE_RELIEF_SCORE:
            continue
        weight = 1 + round((score - FATIGUE_RELIEF_SCORE) / 10)
        nights = [builder.x[(u, d, nc)] for d in first_days for nc in night_codes]
        shifts = [builder.x[(u, d, sc)] for d in first_days for sc in builder.shift_codes]
        if nights:
            terms.append((sum(nights), weight * 2))
        terms.append((sum(shifts), weight))
    return terms


def _predicted_ot_hours(builder: HardConstraintBuilder, solver: cp_model.CpSolver) -> float:
    """เชื่อม ShiftType.compensationRate จริง: นับชั่วโมงของเวรที่มีอัตราค่าตอบแทน > 1.0
    (เวร Premium เช่นเวรดึก/เวรพิเศษ) เป็นชั่วโมง OT ที่คาดการณ์ — ค่าที่ 1.0 คือฐานปกติ"""
    total = 0.0
    for sc, meta in builder.shift_by_code.items():
        rate = meta.get("compensationRate", 1.0) or 1.0
        if rate <= 1.0:
            continue
        hours = shift_hours(meta)
        count = sum(
            1
            for u in builder.users
            for d in builder.days
            if (u, d, sc) in builder.x and solver.Value(builder.x[(u, d, sc)])
        )
        total += hours * count
    return round(total, 2)


def _swap_candidate(
    builder: HardConstraintBuilder,
    assigned: dict[tuple[str, date], str],
    u: str,
    d: date,
    sc: str,
) -> str | None:
    """MVP 2 Sprint 7 (Explainability): หาอีก 1 คนที่ "น่าจะ" สลับมาขึ้นเวรนี้แทนได้โดยไม่ละเมิด
    Hard Constraint หลัก (จองซ้อน, Quick Return, เวรดึกติดต่อกันเกินเกณฑ์) — เป็น Heuristic
    อย่างง่ายสำหรับ change_impact_if_swapped ไม่ใช่การค้นหาคำตอบใหม่แบบ CP-SAT"""
    night_codes = {c for c, meta in builder.shift_by_code.items() if meta.get("crossesMidnight")}
    morning_codes = {c for c in builder.shift_codes if c not in night_codes}
    max_consecutive = next(
        (
            r.parameters.get("maxConsecutiveDays", 3)
            for r in builder.request.rules
            if r.rule_type.value == "HARD" and r.rule_key == "MAX_CONSECUTIVE_NIGHT_SHIFTS"
        ),
        None,
    )
    day_index = {day: i for i, day in enumerate(builder.days)}
    i = day_index[d]

    for c in builder.users:
        if c == u or (c, d) in assigned:
            continue
        prev_day = builder.days[i - 1] if i > 0 else None
        next_day = builder.days[i + 1] if i + 1 < len(builder.days) else None
        if sc in night_codes and next_day and morning_codes & assigned.get((c, next_day), set()):
            continue  # จะเกิด Quick Return
        if sc in morning_codes and prev_day and night_codes & assigned.get((c, prev_day), set()):
            continue  # จะเกิด Quick Return
        if sc in night_codes and max_consecutive is not None:
            run = 1
            j = i - 1
            while j >= 0 and sc in assigned.get((c, builder.days[j]), ()):
                run += 1
                j -= 1
            if run > max_consecutive:
                continue  # จะเกิดเวรดึกติดต่อกันเกินเกณฑ์
        return c
    return None


def solve_schedule(request: ScheduleSuggestRequest) -> ScheduleSuggestResult:
    """
    เกณฑ์ยอมรับตาม PRD หัวข้อ 5.4.3:
      - การละเมิด Hard Constraint = 0 รายการ
      - เวลาประมวลผล ≤ 60 วินาที สำหรับ 80 คน x 31 วัน
      - ทุกช่องต้องแสดงคำอธิบายเหตุผลได้ 100%
      - กรณี Infeasible ต้องระบุเงื่อนไขที่ขัดแย้งได้ 100%
    """
    start_time = time.monotonic()
    # โหลดตอนจัดเวรจริง: OR-Tools ดึง pandas มาด้วย ทำให้บริการบน Vercel เปิดพอร์ตไม่ทัน 25 วินาที
    # ส่วนการตรวจกฎและความเหนื่อยล้าไม่ต้องใช้
    from ortools.sat.python import cp_model

    model = cp_model.CpModel()
    builder = HardConstraintBuilder(model, request)
    builder.build_all()

    # MVP 2 Sprint 6: Objective Function แบบถ่วงน้ำหนักจาก Soft SchedulingRule จริงที่ส่งมา
    # (ดูรายละเอียดการตีความ NIGHT_SHIFT_FAIRNESS / HOLIDAY_SHIFT_FAIRNESS /
    # SHIFT_PATTERN_CONTINUITY ที่ฟังก์ชัน _build_soft_objective ด้านบน)
    _build_soft_objective(model, builder, request)

    # รอบแรกหาคำตอบโดยบังคับกฎทุกข้อตรง ๆ (Solver ลดรูปโมเดลได้เต็มที่ เร็วกว่าการพก Assumption มาก)
    # ค่อยใช้ Assumption เมื่อพิสูจน์แล้วว่าหาคำตอบไม่ได้ เพื่อบอกว่ากฎข้อใดขัดกัน (AIP-01)
    search_model = model.Clone()
    search_model.AddBoolAnd(builder.assumption_lits)
    for u in builder.users:
        for d in builder.days:
            if builder.max_shifts_on(u, d) == 1:
                search_model.AddAtMostOne(builder.x[(u, d, sc)] for sc in builder.shift_codes)
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = request.time_limit_seconds
    solver.parameters.num_search_workers = 8
    status = solver.Solve(search_model)

    if status == cp_model.INFEASIBLE:
        # SufficientAssumptionsForInfeasibility() ไม่น่าเชื่อถือเมื่อใช้หลาย worker (ดู tests/test_solver.py)
        model.ClearObjective()
        model.AddAssumptions(builder.assumption_lits)
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = min(request.time_limit_seconds, 30)
        solver.parameters.num_search_workers = 1
        solver.Solve(model)

    elapsed = time.monotonic() - start_time

    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        night_codes = {sc for sc, meta in builder.shift_by_code.items() if meta.get("crossesMidnight")}
        soft_rule_keys = {
            r.rule_key for r in request.rules if r.rule_type.value == "SOFT" and r.rule_key in MODELED_SOFT_RULE_KEYS
        }
        max_consecutive_night = next(
            (
                r.parameters.get("maxConsecutiveDays", 3)
                for r in request.rules
                if r.rule_type.value == "HARD" and r.rule_key == "MAX_CONSECUTIVE_NIGHT_SHIFTS"
            ),
            None,
        )
        min_staff_rules = {
            r.parameters.get("shiftCode"): r.parameters.get("min")
            for r in request.rules
            if r.rule_type.value == "HARD" and r.rule_key == "MIN_STAFF_PER_SHIFT" and r.parameters
        }

        # ลำดับเดียวที่แน่ชัดในการอ่านค่า solver.Value() ก่อน — ใช้สร้างทั้ง assignments และ
        # เป็นตารางอ้างอิงสำหรับ _swap_candidate (คำนวณครั้งเดียว ไม่ query solver ซ้ำ)
        assigned_lookup: dict[tuple[str, date], set[str]] = defaultdict(set)
        for u in builder.users:
            for d in builder.days:
                for sc in builder.shift_codes:
                    if (u, d, sc) in builder.x and solver.Value(builder.x[(u, d, sc)]):
                        assigned_lookup[(u, d)].add(sc)

        # หมายเหตุ: ห้ามใส่คะแนนความเหนื่อยล้าลงใน reasons — เพื่อนร่วม Ward เห็นเหตุผลของทุกช่อง
        forecast_need = {(n.date, n.shift_type_code): n.rn + n.pn + n.na for n in request.required_fte}
        day_index = {d: i for i, d in enumerate(builder.days)}
        assignments = []
        for (u, d), sc in [(key, code) for key, codes in assigned_lookup.items() for code in sorted(codes)]:
            reasons = [f"ผ่านเงื่อนไขบังคับทั้งหมดที่เกี่ยวข้องกับ {u} ในวันที่ {d.isoformat()}"]

            if sc in night_codes and max_consecutive_night is not None:
                run = 1
                j = day_index[d] - 1
                while j >= 0 and sc in assigned_lookup.get((u, builder.days[j]), ()):
                    run += 1
                    j -= 1
                reasons.append(f"เป็นวันที่ {run} ของเวรดึกติดต่อกัน (ไม่เกินเกณฑ์ {max_consecutive_night} วัน)")

            if sc in min_staff_rules:
                reasons.append(f"จำนวนคนขึ้นเวร {sc} วันนี้ตรงตามขั้นต่ำที่กำหนด ({min_staff_rules[sc]} คน)")

            need = forecast_need.get((d, sc))
            if need:
                reasons.append(f"คาดการณ์ผู้ป่วยแล้วเวรนี้ต้องใช้ {need} คน")

            if "NIGHT_SHIFT_FAIRNESS" in soft_rule_keys and sc in night_codes:
                reasons.append("นับรวมในดัชนีความเป็นธรรมของเวรดึก")

            reasons.append("ไม่มีวันลาที่อนุมัติทับช่วงนี้")

            swap = _swap_candidate(builder, assigned_lookup, u, d, sc)
            change_impact = (
                f"หากต้องการสลับเวรนี้ แนะนำให้สลับกับ {swap} (ไม่ละเมิดเงื่อนไขบังคับหลัก)"
                if swap
                else "ไม่พบผู้ที่สามารถสลับเวรนี้ได้โดยไม่ละเมิดเงื่อนไขบังคับในขณะนี้"
            )

            assignments.append(
                AssignmentExplanation(
                    user_id=u,
                    date=d,
                    shift_type_code=sc,
                    reasons=reasons,
                    change_impact_if_swapped=change_impact,
                )
            )

        night_counts_val = _night_shift_counts(builder, solver)
        gini = _gini(list(night_counts_val.values()))

        return ScheduleSuggestResult(
            status="OPTIMAL" if status == cp_model.OPTIMAL else "TIMEOUT_BEST_EFFORT",
            assignments=assignments,
            quality_score=QualityScore(
                fairness_index=1 - gini,
                gini_coefficient=gini,
                predicted_total_ot_hours=_predicted_ot_hours(builder, solver),
            ),
            solve_time_seconds=elapsed,
        )

    if status != cp_model.INFEASIBLE:
        # หมดเวลาโดยยังไม่พบคำตอบ ไม่ได้แปลว่ากฎขัดกัน — ต้องบอกให้ตรง
        return ScheduleSuggestResult(
            status="INFEASIBLE",
            infeasible_reason=InfeasibleReason(
                conflicting_rule_keys=[],
                explanation=(
                    f"หมดเวลา {request.time_limit_seconds} วินาทีก่อนพบตารางที่ผ่านทุกเงื่อนไข "
                    "ยังไม่ได้พิสูจน์ว่าเงื่อนไขขัดกัน"
                ),
                suggested_relaxations=["ลองใหม่อีกครั้ง", "ลดกำลังคนที่ต้องใช้หรือเพิ่มบุคลากรใน Ward"],
            ),
            solve_time_seconds=elapsed,
        )

    # Infeasible: วินิจฉัยด้วย Assumption — หา Sufficient Assumptions ที่ทำให้ Infeasible
    #
    # หมายเหตุสำคัญ (พบจาก Unit Test): SufficientAssumptionsForInfeasibility() คืนค่าเป็น
    # "ดัชนีตัวแปร" (int, ตรงกับ IntVar.Index()) ไม่ใช่ตัว IntVar object เอง — builder.assumptions
    # คีย์ด้วย index อยู่แล้ว (ดูหมายเหตุที่ __init__/_assume) จึง lookup ตรงได้เลยไม่ต้องสร้าง
    # ตาราง index -> lit ย้อนกลับอีกชั้น — ถ้า index ไหนไม่พบใน dict ให้ข้ามเงียบ ๆ เช่นเดิม
    conflicting_indices = solver.SufficientAssumptionsForInfeasibility()
    conflicting_rule_keys = sorted(
        {builder.assumptions[i][0] for i in conflicting_indices if i in builder.assumptions}
    )
    explanations = [builder.assumptions[i][1] for i in conflicting_indices if i in builder.assumptions]

    return ScheduleSuggestResult(
        status="INFEASIBLE",
        infeasible_reason=InfeasibleReason(
            conflicting_rule_keys=conflicting_rule_keys,
            explanation=(
                "หาคำตอบที่ผ่านเงื่อนไขบังคับทั้งหมดไม่ได้ เงื่อนไขที่ขัดแย้งกันคือ: "
                + "; ".join(explanations[:10])
            ),
            suggested_relaxations=[
                "ยืมกำลังคนจากหอผู้ป่วยอื่นมาเสริมในช่วงที่ขาด",
                "ขออนุมัติผ่อนผันเกณฑ์เฉพาะกรณีจากผู้บริหาร",
                "พิจารณาเปิดเวรพิเศษ (Overtime) เพิ่มเติม",
            ],
        ),
        solve_time_seconds=elapsed,
    )


def check_conflicts(request: ConflictCheckRequest) -> ConflictCheckResult:
    """
    FR-A10 — ตรวจความขัดแย้งของตารางเวรที่มนุษย์แก้มือกับกฎระเบียบทุกข้อ "ในโหมดตรวจสอบ"
    (ไม่ค้นหาคำตอบใหม่เหมือน solve_schedule — ประเมินตรงจากข้อมูลที่ fix ไว้แล้ว)

    ตาม ADR-0002 docstring ของไฟล์นี้: ต้องใช้ความหมายของ ruleKey/parameters ชุดเดียวกับ
    HardConstraintBuilder เป๊ะ ๆ เพื่อไม่ให้ตารางที่ Conflict Check บอกว่า "ผ่าน" กลับกลายเป็น
    ตารางที่ AI Solver (MVP 2) มองว่าละเมิด Hard Constraint — ด้านล่างนี้คือการ Mirror
    ตรรกะของแต่ละ add_*() method แต่ทำงานแบบประเมินตรง (ไม่ผ่าน CP-SAT) เพราะ Input
    เป็นตารางที่ถูกกำหนดครบแล้ว ไม่ใช่ตัวแปรที่ต้องค้นหา
    """
    shift_by_code = {s["code"]: s for s in request.shift_types}
    night_codes = {sc for sc, meta in shift_by_code.items() if meta.get("crossesMidnight")}
    morning_codes = {sc for sc in shift_by_code if sc not in night_codes}

    by_user: dict[str, list[ConflictCheckAssignment]] = defaultdict(list)
    by_user_date: dict[tuple[str, date], list[ConflictCheckAssignment]] = defaultdict(list)
    by_date_shift: dict[tuple[date, str], list[ConflictCheckAssignment]] = defaultdict(list)
    for a in request.assignments:
        by_user[a.user_id].append(a)
        by_user_date[(a.user_id, a.date)].append(a)
        by_date_shift[(a.date, a.shift_type_code)].append(a)
    for items in by_user.values():
        items.sort(key=lambda a: a.date)

    violations: list[ConflictViolation] = []

    def locate(items: list[ConflictCheckAssignment]) -> list[ConflictLocation]:
        return [
            ConflictLocation(assignment_id=i.assignment_id, user_id=i.user_id, date=i.date, shift_type_code=i.shift_type_code)
            for i in items
        ]

    # NO_DOUBLE_BOOKING — ขึ้นหลายเวรในวันเดียวได้ แต่เวรเดียวกันซ้ำหรือเวลาทับกันไม่ได้
    in_month = {a.assignment_id for a in request.assignments}
    timeline: dict[str, list[tuple[datetime, datetime, ConflictCheckAssignment]]] = defaultdict(list)
    for a in [*request.assignments, *request.adjacent_assignments]:
        window = shift_window(shift_by_code.get(a.shift_type_code, {}), a.date)
        if window:
            timeline[a.user_id].append((*window, a))
    for row in timeline.values():
        row.sort(key=lambda t: t[0])

    for (uid, d), items in by_user_date.items():
        for i, first in enumerate(items):
            for second in items[i + 1 :]:
                wa, wb = (shift_window(shift_by_code.get(x.shift_type_code, {}), d) for x in (first, second))
                if first.shift_type_code == second.shift_type_code or (wa and wb and wa[0] < wb[1] and wb[0] < wa[1]):
                    violations.append(
                        ConflictViolation(
                            rule_key="NO_DOUBLE_BOOKING",
                            message=f"{uid} มีเวรที่เวลาทับกันในวันที่ {d.isoformat()}",
                            locations=locate([first, second]),
                        )
                    )

    # MAX_CONSECUTIVE_SHIFTS — บังคับเสมอ นับเวรที่จบแล้วเริ่มเวรถัดไปทันที (รวมเวรของเดือนข้างเคียง)
    limit = max_consecutive_shifts(request.rules)
    for uid, row in timeline.items():
        chains: list[list[ConflictCheckAssignment]] = []
        chain_end: datetime | None = None
        for start, end, a in row:
            if chain_end is not None and start <= chain_end:
                chains[-1].append(a)
                chain_end = max(chain_end, end)
            else:
                chains.append([a])
                chain_end = end
        for chain in chains:
            if len(chain) > limit and any(x.assignment_id in in_month for x in chain):
                violations.append(
                    ConflictViolation(
                        rule_key="MAX_CONSECUTIVE_SHIFTS",
                        message=(
                            f"{uid} ขึ้นเวรต่อเนื่อง {len(chain)} เวรโดยไม่พัก เกินเกณฑ์ {limit} เวร "
                            f"(ช่วง {chain[0].date.isoformat()}–{chain[-1].date.isoformat()})"
                        ),
                        locations=locate(chain),
                    )
                )

    # ดึกต่อเช้า — บังคับเสมอ (แถวกฎ MIN_REST_HOURS รายงานคู่ที่อยู่ในเดือนเองอยู่แล้ว)
    rest_rule = any(r.rule_type.value == "HARD" and r.rule_key == "MIN_REST_HOURS" for r in request.rules)
    for uid, row in timeline.items():
        days = [a for _, _, a in row]
        for cur in (a for a in days if a.shift_type_code in night_codes):
            for nxt in (a for a in days if a.shift_type_code in morning_codes and a.date == cur.date + timedelta(days=1)):
                inside = [x.assignment_id in in_month for x in (cur, nxt)]
                if not any(inside) or (rest_rule and all(inside)):
                    continue
                if follows_directly(shift_by_code[cur.shift_type_code], shift_by_code[nxt.shift_type_code], cur.date):
                    violations.append(
                        ConflictViolation(
                            rule_key="MIN_REST_HOURS",
                            message=(
                                f"{uid} ขึ้นเวร {cur.shift_type_code} วันที่ {cur.date.isoformat()} แล้วขึ้นเวร "
                                f"{nxt.shift_type_code} วันที่ {nxt.date.isoformat()} ทันที (พักไม่ครบเกณฑ์ขั้นต่ำ)"
                            ),
                            locations=locate([cur, nxt]),
                        )
                    )

    for rule in request.rules:
        if rule.rule_type.value != "HARD":
            continue

        if rule.rule_key == "MIN_STAFF_PER_SHIFT":
            shift_code = rule.parameters.get("shiftCode")
            min_count = rule.parameters.get("min", 0)
            if shift_code not in shift_by_code:
                # แจ้งครั้งเดียว ไม่ใช่ทุกวัน เพราะต้องแก้ที่กฎ ไม่ใช่ที่ตาราง
                violations.append(
                    ConflictViolation(
                        rule_key="MIN_STAFF_PER_SHIFT",
                        message=f"กฎจำนวนเจ้าหน้าที่ขั้นต่ำ {min_count} คน ยังไม่ได้เลือกประเภทเวร ให้แก้ไขหรือลบกฎนี้ที่ ตั้งค่า > กฎการจัดเวร",
                        locations=[],
                    )
                )
                continue
            segments = coverage_segments(shift_by_code, shift_code)
            d = date(request.year, request.month, 1)
            while d.month == request.month:
                # นับช่วงเวลาที่มีคนน้อยที่สุดของเวรนี้
                items = min(
                    (
                        [i for sc in sorted(codes) for i in by_date_shift.get((d, sc), []) if i.user_id not in request.support_user_ids]
                        for codes in segments
                    ),
                    key=len,
                )
                if len(items) < min_count:
                    locations = [
                        ConflictLocation(
                            assignment_id=i.assignment_id, user_id=i.user_id, date=d, shift_type_code=i.shift_type_code
                        )
                        for i in items
                    ] or [ConflictLocation(user_id="-", date=d, shift_type_code=shift_code)]
                    violations.append(
                        ConflictViolation(
                            rule_key="MIN_STAFF_PER_SHIFT",
                            message=(
                                f"เวร {shift_code} วันที่ {d.isoformat()} มีบุคลากร {len(items)} คน "
                                f"ต่ำกว่าเกณฑ์ขั้นต่ำ {min_count} คน"
                            ),
                            locations=locations,
                        )
                    )
                d += timedelta(days=1)

        elif rule.rule_key == "MAX_CONSECUTIVE_NIGHT_SHIFTS":
            max_days = rule.parameters.get("maxConsecutiveDays", 3)
            shift_code = rule.parameters.get("shiftCode", "NIGHT")
            night_codes_counted = night_group(shift_by_code, shift_code)
            for uid, items in by_user.items():
                run: list[ConflictCheckAssignment] = []
                for a in items:
                    if a.shift_type_code not in night_codes_counted:
                        continue
                    if run and (a.date - run[-1].date).days == 1:
                        run.append(a)
                    else:
                        run = [a]
                    if len(run) > max_days:
                        violations.append(
                            ConflictViolation(
                                rule_key="MAX_CONSECUTIVE_NIGHT_SHIFTS",
                                message=(
                                    f"{uid} ขึ้นเวร {shift_code} ติดต่อกัน {len(run)} วัน เกินเกณฑ์ {max_days} วัน "
                                    f"(ช่วง {run[0].date.isoformat()}–{run[-1].date.isoformat()})"
                                ),
                                locations=[
                                    ConflictLocation(
                                        assignment_id=x.assignment_id,
                                        user_id=uid,
                                        date=x.date,
                                        shift_type_code=x.shift_type_code,
                                    )
                                    for x in run
                                ],
                            )
                        )

        elif rule.rule_key == "MIN_REST_HOURS":
            for uid, items in by_user.items():
                for cur, nxt in ((a, b) for a in items for b in by_user_date.get((uid, a.date + timedelta(days=1)), [])):
                    if cur.shift_type_code in night_codes and nxt.shift_type_code in morning_codes:
                        violations.append(
                            ConflictViolation(
                                rule_key="MIN_REST_HOURS",
                                message=(
                                    f"{uid} ขึ้นเวร {cur.shift_type_code} วันที่ {cur.date.isoformat()} แล้วขึ้นเวร "
                                    f"{nxt.shift_type_code} วันที่ {nxt.date.isoformat()} ทันที "
                                    "(พักไม่ครบเกณฑ์ขั้นต่ำ)"
                                ),
                                locations=[
                                    ConflictLocation(
                                        assignment_id=cur.assignment_id,
                                        user_id=uid,
                                        date=cur.date,
                                        shift_type_code=cur.shift_type_code,
                                    ),
                                    ConflictLocation(
                                        assignment_id=nxt.assignment_id,
                                        user_id=uid,
                                        date=nxt.date,
                                        shift_type_code=nxt.shift_type_code,
                                    ),
                                ],
                            )
                        )

        elif rule.rule_key == "APPROVED_LEAVE_BLOCK":
            # MVP 3 Sprint 9 เป็นผู้ส่ง approved_leaves จริง — MVP 1 ยังไม่มีข้อมูลนี้
            for leave in request.approved_leaves:
                uid = leave["user_id"]
                start = date.fromisoformat(leave["start_date"])
                end = date.fromisoformat(leave["end_date"])
                for a in by_user.get(uid, []):
                    if start <= a.date <= end:
                        violations.append(
                            ConflictViolation(
                                rule_key="APPROVED_LEAVE_BLOCK",
                                message=(
                                    f"{uid} ถูกมอบหมายเวร {a.shift_type_code} วันที่ {a.date.isoformat()} "
                                    f"ซึ่งอยู่ระหว่างวันลาที่อนุมัติแล้ว ({start.isoformat()}–{end.isoformat()})"
                                ),
                                locations=[
                                    ConflictLocation(
                                        assignment_id=a.assignment_id,
                                        user_id=uid,
                                        date=a.date,
                                        shift_type_code=a.shift_type_code,
                                    )
                                ],
                            )
                        )

    warnings: list[ConflictViolation] = []
    for key, limit, block in work_hour_rules(request.rules):
        (violations if block else warnings).extend(_work_hour_findings(key, limit, request, shift_by_code, timeline))

    return ConflictCheckResult(is_valid=len(violations) == 0, violations=violations, warnings=warnings)


HOUR_LIMIT_TEXT = {
    "MAX_HOURS_PER_DAY": "ทำงานวันที่ {period} รวม {total:g} ชม. เกินเกณฑ์ {limit:g} ชม. ต่อวัน (นับ OT)",
    "MAX_HOURS_PER_WEEK": "ทำงานสัปดาห์ {period} รวม {total:g} ชม. เกินเกณฑ์ {limit:g} ชม. ต่อสัปดาห์ (นับ OT)",
    "MAX_REGULAR_HOURS_PER_WEEK": "ทำงานเวรปกติสัปดาห์ {period} รวม {total:g} ชม. เกินเกณฑ์ {limit:g} ชม. ต่อสัปดาห์ (ไม่นับ OT)",
}


def _work_hour_findings(
    key: str,
    limit: float,
    request: ConflictCheckRequest,
    shift_by_code: dict[str, dict],
    timeline: dict[str, list[tuple[datetime, datetime, ConflictCheckAssignment]]],
) -> list[ConflictViolation]:
    """ความหมายเดียวกับ HardConstraintBuilder.add_work_hour_limits ใช้กับ RN PN NA ไม่รวม จนท."""
    in_month = {a.assignment_id for a in request.assignments}
    support = set(request.support_user_ids)
    night_codes = {sc for sc, meta in shift_by_code.items() if meta.get("crossesMidnight")}
    found: list[ConflictViolation] = []

    def add(message: str, items: list[ConflictCheckAssignment]) -> None:
        # เวรของเดือนข้างเคียงใช้คำนวณเท่านั้น รายงานเมื่อมีเวรของเดือนนี้เกี่ยวข้อง
        if any(i.assignment_id in in_month for i in items):
            locations = [
                ConflictLocation(assignment_id=i.assignment_id, user_id=i.user_id, date=i.date, shift_type_code=i.shift_type_code)
                for i in items
            ]
            found.append(ConflictViolation(rule_key=key, message=message, locations=locations))

    for uid, row in timeline.items():
        if uid in support:
            continue
        if key == REST_KEY:
            for (s1, e1, a), (s2, e2, b) in pairwise(row):
                rest = rest_hours((s1, e1), (s2, e2))
                # ดึกต่อเช้าทันทีเป็นข้อขัดแย้งของ MIN_REST_HOURS อยู่แล้ว ไม่รายงานซ้ำ
                always_blocked = rest == 0 and a.shift_type_code in night_codes and b.shift_type_code not in night_codes and b.date > a.date
                if 0 <= rest < limit and not always_blocked:
                    add(
                        f"{uid} พักระหว่าง เวร {a.shift_type_code} วันที่ {a.date.isoformat()} กับ เวร {b.shift_type_code} "
                        f"วันที่ {b.date.isoformat()} เพียง {rest:g} ชม. ต่ำกว่าเกณฑ์ {limit:g} ชม.",
                        [a, b],
                    )
            continue
        if key == LONG_RUN_KEY:
            by_day: dict[date, list[ConflictCheckAssignment]] = defaultdict(list)
            for _s, _e, a in row:
                by_day[a.date].append(a)
            run: list[date] = []
            long_days = [d for d, items in sorted(by_day.items()) if sum(shift_hours(shift_by_code[i.shift_type_code]) for i in items) >= LONG_DAY_HOURS]
            for i, d in enumerate(long_days):
                run = [*run, d] if run and (d - run[-1]).days == 1 else [d]
                last = i + 1 == len(long_days) or (long_days[i + 1] - d).days != 1
                if last and len(run) > limit:
                    add(
                        f"{uid} ทำงานตั้งแต่ {LONG_DAY_HOURS} ชม. ต่อวันติดกัน {len(run)} วัน เกินเกณฑ์ {limit:g} วัน "
                        f"(ช่วง {run[0].isoformat()}–{run[-1].isoformat()})",
                        [a for day in run for a in by_day[day]],
                    )
            continue
        groups: dict[date, list[ConflictCheckAssignment]] = defaultdict(list)
        for _s, _e, a in row:
            if not (key == "MAX_REGULAR_HOURS_PER_WEEK" and a.is_overtime):
                groups[a.date if key == "MAX_HOURS_PER_DAY" else week_start(a.date)].append(a)
        for start, items in groups.items():
            total = sum(shift_hours(shift_by_code[i.shift_type_code]) for i in items)
            if total > limit:
                period = start.isoformat() if key == "MAX_HOURS_PER_DAY" else f"{start.isoformat()} ถึง {(start + timedelta(days=6)).isoformat()}"
                add(f"{uid} " + HOUR_LIMIT_TEXT[key].format(period=period, total=total, limit=limit), items)
    return found
