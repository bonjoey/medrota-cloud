"""
FR-AI03 ชั้นที่ 1 — Fatigue Score แบบคำนวณตามเกณฑ์ (0-100)

ปัจจัยตาม PRD หัวข้อ 5.4.5 คำนวณจากเวลาเริ่ม-เลิกงานจริงของแต่ละเวร ไม่ใช่จากชื่อเวร

ค่าน้ำหนักและเกณฑ์เตือนเป็นค่าตั้งต้น ต้องสอบเทียบกับหัวหน้าตึกก่อนใช้จริง และเป็นเครื่องมือ
ช่วยบริหารความเสี่ยง ไม่ใช่การวินิจฉัยทางการแพทย์
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from itertools import pairwise

from app.schemas import FatigueFactors, FatigueScoreResult

DEFAULT_WEIGHTS = {
    "cumulative_hours": 0.20,
    "consecutive_night_shifts": 0.30,
    "quick_return_count": 0.30,
    "backward_rotation": 0.10,
    "circadian_low": 0.10,
    "recovery": 0.15,  # หักออก: ยิ่งได้พักหลังชุดเวรดึก คะแนนยิ่งลด
}

DEFAULT_THRESHOLDS = {
    "ICU": {"WARNING": 60, "CRITICAL": 80},
    "ER": {"WARNING": 60, "CRITICAL": 80},
    "GENERAL": {"WARNING": 65, "CRITICAL": 85},
    "OTHER": {"WARNING": 65, "CRITICAL": 85},
}

MIN_REST_HOURS = 11.0
# เตือนเสมอแม้คะแนนรวมไม่ถึงเกณฑ์ (PRD: ชุดเวรดึกและ Quick Return ที่เกินเกณฑ์ต้องตรวจพบ 100%)
NIGHT_RUN_WARNING = 4
NIGHT_RUN_CRITICAL = 6
QUICK_RETURN_WARNING = 3
LEVELS = ["NORMAL", "WARNING", "CRITICAL"]


@dataclass
class ShiftRecord:
    shift_date: date
    start: datetime
    end: datetime
    is_night: bool
    is_estimate: bool = False

    @property
    def hours(self) -> float:
        return (self.end - self.start).total_seconds() / 3600


def _night_run(records: list[ShiftRecord], as_of: date) -> int:
    nights = {r.shift_date for r in records if r.is_night}
    count = 0
    while as_of - timedelta(days=count) in nights:
        count += 1
    return count


def _pairs(records: list[ShiftRecord]) -> list[tuple[ShiftRecord, ShiftRecord, float]]:
    ordered = sorted(records, key=lambda r: r.start)
    return [(a, b, (b.start - a.end).total_seconds() / 3600) for a, b in pairwise(ordered)]


def _band(r: ShiftRecord) -> int:
    """0 = เช้า, 1 = บ่าย, 2 = ดึก"""
    if r.is_night:
        return 2
    return 0 if 4 <= r.start.hour < 12 else 1


def _low_circadian_hours(r: ShiftRecord) -> float:
    total = 0.0
    day = r.start.date()
    while day <= r.end.date():
        lo, hi = datetime.combine(day, time(2)), datetime.combine(day, time(6))
        total += max(0.0, (min(r.end, hi) - max(r.start, lo)).total_seconds() / 3600)
        day += timedelta(days=1)
    return total


def _recovery_days(records: list[ShiftRecord], as_of: date) -> int:
    """วันพักที่เกิดขึ้นแล้วหลังชุดเวรดึกล่าสุด (สูงสุด 7) — ยังอยู่ในชุดเวรดึก = 0"""
    nights = [r.shift_date for r in records if r.is_night]
    if not nights or max(nights) >= as_of:
        return 0
    worked = {r.shift_date for r in records}
    day = max(nights) + timedelta(days=1)
    count = 0
    while day <= as_of and day not in worked and count < 7:
        count += 1
        day += timedelta(days=1)
    return count


def compute_fatigue_score(
    user_id: str,
    as_of: date,
    records: list[ShiftRecord],
    ward_type: str = "GENERAL",
    weights: dict[str, float] | None = None,
    thresholds: dict[str, dict[str, int]] | None = None,
) -> FatigueScoreResult:
    w = {**DEFAULT_WEIGHTS, **(weights or {})}

    def window(days: int) -> list[ShiftRecord]:
        return [r for r in records if as_of - timedelta(days=days) < r.shift_date <= as_of]

    month, fortnight, week = window(28), window(14), window(7)
    rests = _pairs(fortnight)
    factors = FatigueFactors(
        hours_7d=round(sum(r.hours for r in week), 1),
        hours_14d=round(sum(r.hours for r in fortnight), 1),
        hours_28d=round(sum(r.hours for r in month), 1),
        consecutive_night_shifts=_night_run(month, as_of),
        quick_return_count=sum(1 for _, _, rest in rests if rest < MIN_REST_HOURS),
        backward_rotation_count=sum(1 for a, b, rest in rests if rest < 48 and _band(b) < _band(a)),
        circadian_low_hours=round(sum(_low_circadian_hours(r) for r in week), 1),
        recovery_days=_recovery_days(month, as_of),
    )

    parts = {
        "cumulative_hours": max(factors.hours_7d / 60, factors.hours_14d / 110, factors.hours_28d / 200),
        "consecutive_night_shifts": factors.consecutive_night_shifts / 3,
        "quick_return_count": factors.quick_return_count / 3,
        "backward_rotation": factors.backward_rotation_count / 3,
        "circadian_low": factors.circadian_low_hours / 16,
    }
    points = {k: w[k] * min(v, 1.0) * 100 for k, v in parts.items()}
    relief = w["recovery"] * min(factors.recovery_days / 3, 1.0) * 100
    score = max(0, min(100, round(sum(points.values()) - relief)))

    limits = {**DEFAULT_THRESHOLDS, **(thresholds or {})}
    limit = limits.get(ward_type, limits["OTHER"])
    level = 2 if score >= limit["CRITICAL"] else 1 if score >= limit["WARNING"] else 0
    if factors.consecutive_night_shifts >= NIGHT_RUN_CRITICAL:
        level = 2
    elif factors.consecutive_night_shifts >= NIGHT_RUN_WARNING or factors.quick_return_count >= QUICK_RETURN_WARNING:
        level = max(level, 1)

    labels = {
        "cumulative_hours": f"ทำงานสะสม {factors.hours_7d:g} ชม. ใน 7 วัน และ {factors.hours_28d:g} ชม. ใน 28 วัน",
        "consecutive_night_shifts": f"เวรดึกติดกัน {factors.consecutive_night_shifts} คืน",
        "quick_return_count": f"พักระหว่างเวรไม่ถึง {MIN_REST_HOURS:g} ชม. {factors.quick_return_count} ครั้งใน 14 วัน",
        "backward_rotation": f"หมุนเวรย้อนทิศ {factors.backward_rotation_count} ครั้งใน 14 วัน",
        "circadian_low": f"ทำงานช่วง 02:00-06:00 รวม {factors.circadian_low_hours:g} ชม. ใน 7 วัน",
    }
    ranked = sorted((k for k in points if points[k] > 0), key=lambda k: -points[k])

    return FatigueScoreResult(
        user_id=user_id,
        score_date=as_of,
        score=score,
        factors=factors,
        causes=[labels[k] for k in ranked[:3]],
        risk_level=LEVELS[level],
        is_estimate=any(r.is_estimate for r in month),
    )
