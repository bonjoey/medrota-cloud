"""เกณฑ์ชั่วโมงทำงาน: ตรวจตารางและตัวจัดเวรต้องตีความตรงกัน (ADR-0002)"""
from collections import defaultdict
from datetime import date, timedelta

import pytest

from app.schemas import (
    ConflictCheckAssignment,
    ConflictCheckRequest,
    ScheduleSuggestRequest,
)
from app.solver.constraint_model import check_conflicts, solve_schedule

SHIFTS = [
    {"code": "M", "startTime": "08:00", "endTime": "16:00", "crossesMidnight": False},
    {"code": "A", "startTime": "16:00", "endTime": "00:00", "crossesMidnight": False},
    {"code": "N", "startTime": "00:00", "endTime": "08:00", "crossesMidnight": True},
]


def rule(key, hours, mode="WARN"):
    name = "minHours" if key == "MIN_HOURS_BETWEEN_SHIFTS" else "maxHours"
    return {"rule_key": key, "rule_type": "HARD", "parameters": {name: hours, "mode": mode}}


def shift(day, code, ot=False, user="u1", month=1):
    return ConflictCheckAssignment(
        assignment_id=f"{user}-{month}-{day}-{code}", user_id=user, date=date(2027, month, day), shift_type_code=code, is_overtime=ot
    )


def check(assignments, rules, **extra):
    return check_conflicts(
        ConflictCheckRequest(
            hospital_id="h", ward_id="w", month=1, year=2027, shift_types=SHIFTS, assignments=assignments, rules=rules, **extra
        )
    )


def test_warning_does_not_block_but_block_does():
    double = [shift(5, "M"), shift(5, "A", ot=True)]
    warned = check(double, [rule("MAX_HOURS_PER_DAY", 12)])
    assert warned.is_valid and not warned.violations and "16 ชม." in warned.warnings[0].message
    blocked = check(double, [rule("MAX_HOURS_PER_DAY", 12, "BLOCK")])
    assert not blocked.is_valid and len(blocked.violations) == 1 and not blocked.warnings


def test_week_is_monday_to_sunday_and_overtime_counts_only_in_total():
    # 4-10 ม.ค. 2570 คือจันทร์-อาทิตย์
    week = [shift(d, "M", ot=d >= 9) for d in range(4, 11)]
    rules = [rule("MAX_HOURS_PER_WEEK", 52), rule("MAX_REGULAR_HOURS_PER_WEEK", 48)]
    result = check(week, rules)
    assert [w.rule_key for w in result.warnings] == ["MAX_HOURS_PER_WEEK"]
    assert "56 ชม." in result.warnings[0].message
    assert not check(week[:6] + [shift(11, "M")], rules).warnings


def test_week_across_months_uses_adjacent_shifts():
    # 28 ธ.ค. 2569 - 3 ม.ค. 2570
    before = [
        ConflictCheckAssignment(assignment_id=f"p{d}", user_id="u1", date=date(2026, 12, d), shift_type_code="M") for d in range(28, 32)
    ]
    january = [shift(d, "M") for d in (1, 2, 3)]
    rules = [rule("MAX_HOURS_PER_WEEK", 52)]
    assert len(check(january, rules, adjacent_assignments=before).warnings) == 1
    assert not check(january, rules).warnings
    # สัปดาห์ที่ไม่มีเวรของเดือนนี้เลย ไม่ใช่เรื่องของเดือนนี้
    assert not check([shift(20, "M")], [rule("MAX_HOURS_PER_WEEK", 8)], adjacent_assignments=before).warnings


@pytest.mark.parametrize(
    ("first", "second", "found"),
    [
        ((5, "A"), (6, "M"), 1),  # บ่ายต่อเช้า พัก 8 ชม.
        ((5, "N"), (6, "A"), 1),  # ดึกต่อบ่ายวันถัดไป พัก 8 ชม.
        ((5, "M"), (5, "N"), 1),  # เช้าต่อดึกวันเดียวกัน พัก 8 ชม.
        ((5, "M"), (5, "A"), 1),  # ควบเวร ไม่ได้พัก
        ((5, "M"), (6, "M"), 0),
        ((5, "A"), (6, "A"), 0),
        ((5, "N"), (6, "M"), 0),  # MIN_REST_HOURS ที่บังคับเสมอรายงานแล้ว
    ],
)
def test_rest_between_shifts(first, second, found):
    result = check([shift(*first), shift(*second)], [rule("MIN_HOURS_BETWEEN_SHIFTS", 11)])
    assert len(result.warnings) == found


def test_support_staff_are_not_covered():
    assert not check([shift(5, "M"), shift(5, "A")], [rule("MAX_HOURS_PER_DAY", 12)], support_user_ids=["u1"]).warnings


ALL = [("MAX_HOURS_PER_DAY", 12), ("MAX_HOURS_PER_WEEK", 52), ("MAX_REGULAR_HOURS_PER_WEEK", 48), ("MIN_HOURS_BETWEEN_SHIFTS", 11)]


def solve(mode, staff=20, need=(5, 4, 4), **extra):
    minimum = [
        {"rule_key": "MIN_STAFF_PER_SHIFT", "rule_type": "HARD", "parameters": {"shiftCode": c, "min": n}} for c, n in zip("MAN", need)
    ]
    limits = [rule(k, h, mode) for k, h in ALL] if mode else []
    request = ScheduleSuggestRequest(
        hospital_id="h",
        ward_id="w",
        month=1,
        year=2027,
        staff=[{"user_id": f"n{i:02d}", "position_level": "RN", "ward_id": "w"} for i in range(staff)],
        shift_types=SHIFTS,
        rules=[*minimum, *limits],
        time_limit_seconds=20,
        **extra,
    )
    return solve_schedule(request), minimum


def recheck(result, rules, **extra):
    rows = [
        ConflictCheckAssignment(assignment_id=str(i), user_id=a.user_id, date=a.date, shift_type_code=a.shift_type_code)
        for i, a in enumerate(result.assignments)
    ]
    return check(rows, rules, **extra)


@pytest.mark.parametrize("mode", ["WARN", "BLOCK"])
def test_solver_respects_limits_when_staff_is_enough(mode):
    before = [
        ConflictCheckAssignment(assignment_id=f"p{d}{i}", user_id=f"n{i:02d}", date=date(2026, 12, d), shift_type_code="A")
        for d in range(28, 32)
        for i in range(4)
    ]
    result, minimum = solve(mode, adjacent_assignments=before)
    assert result.status != "INFEASIBLE", result.infeasible_reason
    checked = recheck(result, [*minimum, *(rule(k, h, "BLOCK") for k, h in ALL)], adjacent_assignments=before)
    assert checked.is_valid, [v.message for v in checked.violations[:5]]
    days = defaultdict(set)
    for a in result.assignments:
        days[a.user_id].add(a.date)
    totals = [len(d) for d in days.values()]
    assert len(days) == 20 and max(totals) - min(totals) <= 3, totals


def test_solver_warn_still_gives_a_roster_when_staff_is_short_but_block_explains():
    # 7 คน เวรละ 2 คน = 42 เวรต่อสัปดาห์ ต้องขึ้นคนละ 6 วัน พอดีเกณฑ์ 48 ส่วน 6 คนไม่พอ
    warned, minimum = solve("WARN", staff=6, need=(2, 2, 2))
    assert warned.status != "INFEASIBLE"
    assert recheck(warned, minimum).is_valid
    blocked, _ = solve("BLOCK", staff=6, need=(2, 2, 2))
    assert blocked.status == "INFEASIBLE"


def test_block_does_not_fail_on_shifts_that_are_already_over():
    days = [date(2027, 1, 1) + timedelta(days=i) for i in range(31)]
    fixed = [
        ConflictCheckAssignment(assignment_id=f"{i}-{d}", user_id=f"n{i:02d}", date=d, shift_type_code="M") for i in range(5) for d in days
    ]
    result, _ = solve(
        "BLOCK",
        need=(5, 0, 0),
        fixed_assignments=fixed,
        resolve_window={"start_date": "2027-01-10", "end_date": "2027-01-11"},
        keep_assigned_in_window=True,
        required_fte=[{"date": f"2027-01-{d}", "shift_type_code": "M", "rn": 5, "pn": 0, "na": 0} for d in (10, 11)],
    )
    assert result.status != "INFEASIBLE", result.infeasible_reason
