"""เวร 8 และ 12 ชม.: นับคนตามช่วงเวลาที่อยู่จริง และ AI จัดได้ทั้งสองแบบหรือผสมกัน"""
from collections import Counter
from datetime import date

import pytest

from app.schemas import (
    ConflictCheckAssignment,
    ConflictCheckRequest,
    ScheduleSuggestRequest,
)
from app.solver.constraint_model import (
    check_conflicts,
    coverage_segments,
    solve_schedule,
)

SHIFTS = [
    {"code": "M", "startTime": "08:00", "endTime": "16:00", "crossesMidnight": False},
    {"code": "A", "startTime": "16:00", "endTime": "00:00", "crossesMidnight": False},
    {"code": "N", "startTime": "00:00", "endTime": "08:00", "crossesMidnight": True},
    {"code": "D12", "startTime": "08:00", "endTime": "20:00", "crossesMidnight": False},
    {"code": "N12", "startTime": "20:00", "endTime": "08:00", "crossesMidnight": True},
]
HOURS = {"M": 8, "A": 8, "N": 8, "D12": 12, "N12": 12}
MINIMUM = [
    {"rule_key": "MIN_STAFF_PER_SHIFT", "rule_type": "HARD", "parameters": {"shiftCode": c, "min": n}} for c, n in (("M", 5), ("A", 4), ("N", 4))
]


def limits(mode):
    values = [
        ("MAX_HOURS_PER_DAY", "maxHours", 12),
        ("MAX_HOURS_PER_WEEK", "maxHours", 52),
        ("MAX_REGULAR_HOURS_PER_WEEK", "maxHours", 48),
        ("MIN_HOURS_BETWEEN_SHIFTS", "minHours", 11),
        ("MAX_CONSECUTIVE_LONG_DAYS", "maxDays", 3),
    ]
    return [{"rule_key": k, "rule_type": "HARD", "parameters": {p: v, "mode": mode}} for k, p, v in values]


def check(assignments, rules, **extra):
    return check_conflicts(
        ConflictCheckRequest(
            hospital_id="h", ward_id="w", month=1, year=2027, shift_types=SHIFTS, assignments=assignments, rules=rules, **extra
        )
    )


def row(user, day, code):
    return ConflictCheckAssignment(assignment_id=f"{user}-{day}-{code}", user_id=user, date=date(2027, 1, day), shift_type_code=code)


def test_segments():
    by_code = {s["code"]: s for s in SHIFTS}
    assert coverage_segments(by_code, "M") == [{"M", "D12"}]
    assert coverage_segments(by_code, "A") == [{"A", "D12"}, {"A", "N12"}]
    assert coverage_segments(by_code, "N") == [{"N", "N12"}]


def test_twelve_hour_people_count_toward_each_period_they_cover():
    rules = [{"rule_key": "MIN_STAFF_PER_SHIFT", "rule_type": "HARD", "parameters": {"shiftCode": "A", "min": 2}}]
    everyday = [row(u, d, "A") for u in ("a", "b") for d in range(2, 32)]
    assert check([*everyday, *(row(u, 1, c) for u, c in (("a", "D12"), ("b", "D12"), ("c", "N12"), ("d", "N12")))], rules).is_valid
    # ช่วง 20-24 เหลือคนเดียว
    short = check([*everyday, *(row(u, 1, c) for u, c in (("a", "D12"), ("b", "D12"), ("c", "N12")))], rules)
    assert [v.message for v in short.violations] == ["เวร A วันที่ 2027-01-01 มีบุคลากร 1 คน ต่ำกว่าเกณฑ์ขั้นต่ำ 2 คน"]


def test_long_days_in_a_row_and_mixed_nights():
    rules = limits("WARN")[-1:]
    assert not check([row("a", d, "D12") for d in (4, 5, 6)], rules).warnings
    found = check([row("a", d, "D12") for d in (4, 5, 6, 7)], rules).warnings
    assert len(found) == 1 and "ติดกัน 4 วัน" in found[0].message
    # ควบเวร 8+8 ก็เป็นวันที่ทำงานเกิน 12 ชม.
    assert check([*(row("a", d, "D12") for d in (4, 5, 6)), row("a", 7, "M"), row("a", 7, "A")], rules).warnings
    nights = [{"rule_key": "MAX_CONSECUTIVE_NIGHT_SHIFTS", "rule_type": "HARD", "parameters": {"shiftCode": "N", "maxConsecutiveDays": 2}}]
    assert len(check([row("a", 4, "N"), row("a", 5, "N12"), row("a", 6, "N")], nights).violations) == 1


@pytest.mark.parametrize("allowed", [["M", "A", "N"], ["D12", "N12"], ["M", "A", "N", "D12", "N12"]])
@pytest.mark.parametrize("mode", ["WARN", "BLOCK"])
def test_solver_uses_only_chosen_shifts_and_passes_the_check(allowed, mode):
    nights = {"rule_key": "MAX_CONSECUTIVE_NIGHT_SHIFTS", "rule_type": "HARD", "parameters": {"shiftCode": "N", "maxConsecutiveDays": 3}}
    result = solve_schedule(
        ScheduleSuggestRequest(
            hospital_id="h",
            ward_id="w",
            month=1,
            year=2027,
            staff=[{"user_id": f"n{i:02d}", "position_level": "RN", "ward_id": "w"} for i in range(20)],
            shift_types=SHIFTS,
            allowed_shift_codes=allowed,
            rules=[*MINIMUM, nights, *limits(mode)],
            time_limit_seconds=20,
        )
    )
    assert result.status != "INFEASIBLE", result.infeasible_reason
    assert {a.shift_type_code for a in result.assignments} <= set(allowed)
    rows = [row(a.user_id, a.date.day, a.shift_type_code) for a in result.assignments]
    checked = check(rows, [*MINIMUM, nights, *limits("BLOCK")])
    assert checked.is_valid, [v.message for v in checked.violations[:5]]
    hours = Counter()
    for a in result.assignments:
        hours[a.user_id] += HOURS[a.shift_type_code]
    assert len(hours) == 20 and max(hours.values()) - min(hours.values()) <= 24, hours


def test_forecast_demand_is_met_by_twelve_hour_shifts():
    need = [{"date": f"2027-01-{d:02d}", "shift_type_code": c, "rn": 1, "pn": 1, "na": 0} for d in range(1, 32) for c in "MAN"]
    levels = ["RN", "RN", "RN", "RN", "RN", "PN", "PN", "PN", "PN", "PN"]
    result = solve_schedule(
        ScheduleSuggestRequest(
            hospital_id="h", ward_id="w", month=1, year=2027, shift_types=SHIFTS, rules=[], required_fte=need, allowed_shift_codes=["D12", "N12"],
            staff=[{"user_id": f"n{i}", "position_level": lv, "ward_id": "w"} for i, lv in enumerate(levels)], time_limit_seconds=10,
        )
    )
    counts = Counter((a.date, a.shift_type_code) for a in result.assignments)
    assert len(counts) == 62 and set(counts.values()) == {2}, result.infeasible_reason


@pytest.mark.parametrize("allowed", [["D12", "N12"], ["M", "A", "N"]])
def test_all_rules_together_with_a_subset_of_shifts(allowed):
    """กฎให้น้ำหนัก ความเหนื่อยล้า วันลา ชั่วโมงต่อเดือน และเวรเดือนก่อน ต้องไม่อ้างเวรที่ไม่ได้เลือก"""
    soft = [{"rule_key": k, "rule_type": "SOFT", "parameters": {}, "weight": 3} for k in ("NIGHT_SHIFT_FAIRNESS", "HOLIDAY_SHIFT_FAIRNESS", "SHIFT_PATTERN_CONTINUITY")]
    hard = [
        {"rule_key": "MAX_CONSECUTIVE_NIGHT_SHIFTS", "rule_type": "HARD", "parameters": {"shiftCode": "N", "maxConsecutiveDays": 2}},
        {"rule_key": "MIN_REST_HOURS", "rule_type": "HARD", "parameters": {}},
        {"rule_key": "APPROVED_LEAVE_BLOCK", "rule_type": "HARD", "parameters": {}},
        {"rule_key": "MIN_STAFF_PER_SHIFT", "rule_type": "HARD", "parameters": {"shiftCode": "M", "min": 2}},
    ]
    need = [{"date": f"2027-01-{d:02d}", "shift_type_code": c, "rn": 2, "pn": 0, "na": 0} for d in range(1, 32) for c in "MAN"]
    result = solve_schedule(
        ScheduleSuggestRequest(
            hospital_id="h",
            ward_id="w",
            month=1,
            year=2027,
            shift_types=SHIFTS,
            allowed_shift_codes=allowed,
            rules=[*soft, *hard, *limits("WARN")],
            required_fte=need,
            staff=[{"user_id": f"n{i:02d}", "position_level": "RN", "ward_id": "w"} for i in range(14)],
            fatigue_scores={"n00": 80, "n01": 60},
            approved_leaves=[{"user_id": "n02", "start_date": "2027-01-05", "end_date": "2027-01-08"}],
            adjacent_assignments=[ConflictCheckAssignment(assignment_id="p", user_id="n03", date=date(2026, 12, 31), shift_type_code="N12")],
            max_hours_per_month=200,
            time_limit_seconds=10,
        )
    )
    assert result.status != "INFEASIBLE", result.infeasible_reason
    assert {a.shift_type_code for a in result.assignments} <= set(allowed)


def test_rule_without_a_shift_is_reported_once():
    rules = [{"rule_key": "MIN_STAFF_PER_SHIFT", "rule_type": "HARD", "parameters": {"shiftCode": "", "min": 5}}]
    result = check([row("a", 1, "M")], rules)
    assert not result.is_valid and len(result.violations) == 1 and "ยังไม่ได้เลือกประเภทเวร" in result.violations[0].message
