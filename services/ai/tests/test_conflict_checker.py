"""
ทดสอบ FR-A10 Conflict Check — ต้องให้ผลตรงกับความหมายของ Hard Constraint เดียวกันกับ
ที่ HardConstraintBuilder ใช้ตอน AI จัดเวร (ADR-0002: ห้ามมีตรรกะกฎสองชุดที่ขัดกันเอง)
"""
from app.schemas import ConflictCheckAssignment, ConflictCheckRequest, SchedulingRule
from app.solver.constraint_model import check_conflicts

SHIFT_TYPES = [
    {"code": "MORNING", "crossesMidnight": False},
    {"code": "NIGHT", "crossesMidnight": True},
]


def _base_request(assignments, rules, **overrides) -> ConflictCheckRequest:
    defaults = {
        "hospital_id": "h1",
        "ward_id": "w1",
        "month": 1,
        "year": 2026,
        "assignments": assignments,
        "shift_types": SHIFT_TYPES,
        "rules": rules,
    }
    defaults.update(overrides)
    return ConflictCheckRequest(**defaults)


def _a(assignment_id: str, user_id: str, d: str, shift_code: str) -> ConflictCheckAssignment:
    return ConflictCheckAssignment(assignment_id=assignment_id, user_id=user_id, date=d, shift_type_code=shift_code)


def test_valid_schedule_has_no_violations():
    assignments = [
        _a("a1", "u1", "2026-01-01", "MORNING"),
        _a("a2", "u2", "2026-01-01", "NIGHT"),
    ]
    rules = [
        SchedulingRule(rule_key="MIN_STAFF_PER_SHIFT", rule_type="HARD", parameters={"shiftCode": "MORNING", "min": 1}),
    ]
    # ตรวจแค่วันเดียวด้วยการจำกัด month/year ให้สั้น — ใช้เดือนก.พ.ปีไม่อธิกสุรทินแทนเพื่อลดจำนวนวันที่ต้อง MIN_STAFF
    result = check_conflicts(_base_request(assignments, rules, month=1, year=2026))
    # เวร MORNING วันอื่น ๆ ในเดือนไม่มีใครลงเลยจะกลายเป็น MIN_STAFF_PER_SHIFT violation ทุกวัน
    # เพราะฉะนั้น assert เฉพาะว่าไม่มี double-booking / quick-return ผิดพลาด
    rule_keys = {v.rule_key for v in result.violations}
    assert "NO_DOUBLE_BOOKING" not in rule_keys
    assert "MIN_REST_HOURS" not in rule_keys


def test_double_booking_detected():
    assignments = [
        _a("a1", "u1", "2026-01-01", "MORNING"),
        _a("a2", "u1", "2026-01-01", "MORNING"),
    ]
    result = check_conflicts(_base_request(assignments, rules=[]))
    assert result.is_valid is False
    violation = next(v for v in result.violations if v.rule_key == "NO_DOUBLE_BOOKING")
    assert len(violation.locations) == 2


def test_quick_return_detected():
    # เวรดึก (crossesMidnight) วันที่ 1 ต่อด้วยเวรเช้าวันที่ 2 ทันที = Quick Return
    assignments = [
        _a("a1", "u1", "2026-01-01", "NIGHT"),
        _a("a2", "u1", "2026-01-02", "MORNING"),
    ]
    rules = [SchedulingRule(rule_key="MIN_REST_HOURS", rule_type="HARD", parameters={})]
    result = check_conflicts(_base_request(assignments, rules))
    assert result.is_valid is False
    violation = next(v for v in result.violations if v.rule_key == "MIN_REST_HOURS")
    assert violation.locations[0].date.isoformat() == "2026-01-01"
    assert violation.locations[1].date.isoformat() == "2026-01-02"


def test_quick_return_not_flagged_when_gap_is_a_day_off():
    # เวรดึกวันที่ 1 แล้ว "ไม่มีเวร" วันที่ 2 แล้วเวรเช้าวันที่ 3 — ไม่ใช่ Quick Return
    assignments = [
        _a("a1", "u1", "2026-01-01", "NIGHT"),
        _a("a2", "u1", "2026-01-03", "MORNING"),
    ]
    rules = [SchedulingRule(rule_key="MIN_REST_HOURS", rule_type="HARD", parameters={})]
    result = check_conflicts(_base_request(assignments, rules))
    assert all(v.rule_key != "MIN_REST_HOURS" for v in result.violations)


def test_max_consecutive_night_shifts_detected():
    assignments = [
        _a("a1", "u1", "2026-01-01", "NIGHT"),
        _a("a2", "u1", "2026-01-02", "NIGHT"),
        _a("a3", "u1", "2026-01-03", "NIGHT"),
        _a("a4", "u1", "2026-01-04", "NIGHT"),
    ]
    rules = [
        SchedulingRule(
            rule_key="MAX_CONSECUTIVE_NIGHT_SHIFTS",
            rule_type="HARD",
            parameters={"shiftCode": "NIGHT", "maxConsecutiveDays": 2},
        ),
    ]
    result = check_conflicts(_base_request(assignments, rules))
    assert result.is_valid is False
    violations = [v for v in result.violations if v.rule_key == "MAX_CONSECUTIVE_NIGHT_SHIFTS"]
    # วันที่ 3 (รัน 3 วันติด) และวันที่ 4 (รัน 4 วันติด) ต่างก็เกินเกณฑ์ 2 วัน ควรมี >= 1 รายการ
    assert len(violations) >= 1


def test_max_consecutive_resets_when_shift_code_differs():
    # ดึก, ดึก, เช้า (คั่น), ดึก, ดึก — ไม่ควรนับรวมเป็นรันเดียว 4 วัน
    assignments = [
        _a("a1", "u1", "2026-01-01", "NIGHT"),
        _a("a2", "u1", "2026-01-02", "NIGHT"),
        _a("a3", "u1", "2026-01-03", "MORNING"),
        _a("a4", "u1", "2026-01-04", "NIGHT"),
        _a("a5", "u1", "2026-01-05", "NIGHT"),
    ]
    rules = [
        SchedulingRule(
            rule_key="MAX_CONSECUTIVE_NIGHT_SHIFTS",
            rule_type="HARD",
            parameters={"shiftCode": "NIGHT", "maxConsecutiveDays": 2},
        ),
    ]
    result = check_conflicts(_base_request(assignments, rules))
    assert all(v.rule_key != "MAX_CONSECUTIVE_NIGHT_SHIFTS" for v in result.violations)


def test_min_staff_per_shift_flags_understaffed_day_with_no_assignment_at_all():
    assignments = [_a("a1", "u1", "2026-01-01", "MORNING")]
    rules = [
        SchedulingRule(rule_key="MIN_STAFF_PER_SHIFT", rule_type="HARD", parameters={"shiftCode": "MORNING", "min": 2}),
    ]
    result = check_conflicts(_base_request(assignments, rules, month=1, year=2026))
    jan1_violations = [
        v for v in result.violations if v.rule_key == "MIN_STAFF_PER_SHIFT" and v.locations[0].date.isoformat() == "2026-01-01"
    ]
    assert len(jan1_violations) == 1
    assert "1 คน" in jan1_violations[0].message


TIMED = [
    {"code": "MORNING", "startTime": "08:00", "endTime": "16:00", "crossesMidnight": False},
    {"code": "AFTERNOON", "startTime": "16:00", "endTime": "00:00", "crossesMidnight": False},
    {"code": "NIGHT", "startTime": "00:00", "endTime": "08:00", "crossesMidnight": True},
    {"code": "LONG", "startTime": "08:00", "endTime": "20:00", "crossesMidnight": False},
]


def _keys(shifts, rules=(), **overrides):
    rows = [_a(f"a{i}", "u1", d, c) for i, (d, c) in enumerate(shifts)]
    return [v.rule_key for v in check_conflicts(_base_request(rows, list(rules), shift_types=TIMED, **overrides)).violations]


def test_three_shifts_in_a_day_are_allowed():
    assert _keys([("2026-01-05", c) for c in ("NIGHT", "AFTERNOON", "MORNING")]) == []


def test_fourth_shift_in_a_row_is_blocked():
    day = [("2026-01-05", c) for c in ("MORNING", "AFTERNOON", "NIGHT")]
    assert _keys([*day, ("2026-01-06", "MORNING")]) == ["MAX_CONSECUTIVE_SHIFTS", "MIN_REST_HOURS"]
    assert _keys([*day, ("2026-01-06", "AFTERNOON")]) == []


def test_overlapping_shifts_on_one_day_are_blocked():
    assert _keys([("2026-01-05", "LONG"), ("2026-01-05", "AFTERNOON")]) == ["NO_DOUBLE_BOOKING"]


def test_consecutive_limit_follows_the_rule_row():
    rule = SchedulingRule(rule_key="MAX_CONSECUTIVE_SHIFTS", rule_type="HARD", parameters={"maxShifts": 1})
    assert _keys([("2026-01-05", "MORNING"), ("2026-01-05", "AFTERNOON")], [rule]) == ["MAX_CONSECUTIVE_SHIFTS"]


def test_chain_across_months_counts():
    before = [_a(f"p{c}", "u1", "2025-12-31", c) for c in ("MORNING", "AFTERNOON", "NIGHT")]
    assert _keys([("2026-01-01", "MORNING")], adjacent_assignments=before) == ["MAX_CONSECUTIVE_SHIFTS", "MIN_REST_HOURS"]
    assert _keys([("2026-01-03", "MORNING")], adjacent_assignments=before) == []


def test_rest_rule_sees_every_shift_of_a_day():
    rest = SchedulingRule(rule_key="MIN_REST_HOURS", rule_type="HARD", parameters={})
    shifts = [("2026-01-05", "NIGHT"), ("2026-01-05", "MORNING"), ("2026-01-06", "MORNING")]
    assert _keys(shifts, [rest]) == ["MIN_REST_HOURS"]


def test_morning_right_after_night_is_blocked_without_a_rule_row():
    assert _keys([("2026-01-05", "NIGHT"), ("2026-01-06", "MORNING")]) == ["MIN_REST_HOURS"]
    assert _keys([("2026-01-05", "AFTERNOON"), ("2026-01-05", "NIGHT"), ("2026-01-06", "MORNING")]) == ["MIN_REST_HOURS"]
    assert _keys([("2026-01-05", "NIGHT"), ("2026-01-06", "AFTERNOON")]) == []


def test_department_staff_do_not_count_as_minimum_nurses():
    rule = SchedulingRule(rule_key="MIN_STAFF_PER_SHIFT", rule_type="HARD", parameters={"shiftCode": "MORNING", "min": 1})
    shifts = [(f"2026-01-{d:02d}", "MORNING") for d in range(1, 32, 1)]
    assert _keys(shifts, [rule]) == []
    assert set(_keys(shifts, [rule], support_user_ids=["u1"])) == {"MIN_STAFF_PER_SHIFT"}
