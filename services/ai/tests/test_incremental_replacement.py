"""หาคนแทนผู้ลา: คนที่มีเวรอยู่แล้วต้องได้เวรเดิม และจำนวนคนต่อเวรไม่ลดลง"""

from datetime import date

from app.schemas import ScheduleSuggestRequest
from app.solver.constraint_model import solve_schedule

DAY = date(2026, 11, 10)


def _request(leavers: list[str]) -> ScheduleSuggestRequest:
    users = [f"u{i}" for i in range(6)]
    fixed = [("u0", "MORNING"), ("u1", "MORNING"), ("u2", "NIGHT")]
    return ScheduleSuggestRequest(
        hospital_id="h", ward_id="w", month=11, year=2026,
        staff=[{"user_id": u, "position_level": "RN", "ward_id": "w"} for u in users],
        shift_types=[
            {"code": "MORNING", "startTime": "08:00", "endTime": "16:00", "crossesMidnight": False},
            {"code": "NIGHT", "startTime": "00:00", "endTime": "08:00", "crossesMidnight": True},
        ],
        rules=[],
        approved_leaves=[{"user_id": u, "start_date": str(DAY), "end_date": str(DAY)} for u in leavers],
        fixed_assignments=[
            {"assignment_id": u, "user_id": u, "date": DAY, "shift_type_code": c} for u, c in fixed if u not in leavers
        ],
        resolve_window={"start_date": DAY, "end_date": DAY},
        keep_assigned_in_window=True,
        required_fte=[
            {"date": DAY, "shift_type_code": "MORNING", "rn": 2, "pn": 0, "na": 0},
            {"date": DAY, "shift_type_code": "NIGHT", "rn": 1, "pn": 0, "na": 0},
        ],
        time_limit_seconds=10,
    )


def test_only_the_leaver_is_replaced():
    result = solve_schedule(_request(["u0"]))
    got = {(a.user_id, a.shift_type_code) for a in result.assignments}
    assert {("u1", "MORNING"), ("u2", "NIGHT")} <= got
    assert len(got) == 3
    assert not any(u == "u0" for u, _ in got)


def test_idle_people_are_not_pulled_in_by_fairness():
    """คนที่ไม่มีเวรเลยหลายคน ต้องได้แทนแค่ 1 ตำแหน่งที่ว่าง"""
    request = _request(["u0"])
    busy = [{"assignment_id": f"{u}{d}", "user_id": u, "date": date(2026, 11, d), "shift_type_code": "MORNING"} for u in ("u1", "u2") for d in range(15, 25)]
    request = ScheduleSuggestRequest(**{**request.model_dump(), "fixed_assignments": [*[f.model_dump() for f in request.fixed_assignments], *busy]})
    result = solve_schedule(request)
    assert len([a for a in result.assignments if a.date == DAY]) == 3


def test_nobody_available_is_reported():
    result = solve_schedule(_request(["u0", "u3", "u4", "u5"]))
    assert result.status == "INFEASIBLE"


def test_existing_double_shift_is_kept_and_not_extended():
    """หัวหน้าเพิ่มเวรเองไว้ 2-3 เวรในวันเดียว: หาคนแทนต้องยังได้ และไม่ต่อเวรให้คนนั้นจนเกิน 3"""
    base = _request(["u0"]).model_dump()
    shift_types = [*base["shift_types"], {"code": "AFTERNOON", "startTime": "16:00", "endTime": "00:00", "crossesMidnight": False}]
    day_before = [
        {"assignment_id": f"x{c}", "user_id": "u3", "date": date(2026, 11, 9), "shift_type_code": c}
        for c in ("MORNING", "AFTERNOON", "NIGHT")
    ]
    same_day = [{"assignment_id": "y", "user_id": "u1", "date": DAY, "shift_type_code": "NIGHT"}]
    rules = [{"rule_key": k, "rule_type": "SOFT", "parameters": {}, "weight": 3} for k in ("SHIFT_PATTERN_CONTINUITY", "NIGHT_SHIFT_FAIRNESS")]
    fte = [base["required_fte"][0], {**base["required_fte"][1], "rn": 2}]
    leavers = [{"user_id": u, "start_date": str(DAY), "end_date": str(DAY)} for u in ("u0", "u4")]
    request = ScheduleSuggestRequest(**{
        **base, "shift_types": shift_types, "rules": rules, "required_fte": fte, "approved_leaves": leavers,
        "fixed_assignments": [*base["fixed_assignments"], *day_before, *same_day],
    })
    result = solve_schedule(request)
    got = {(a.user_id, a.date, a.shift_type_code) for a in result.assignments}
    assert {("u1", DAY, "MORNING"), ("u1", DAY, "NIGHT")} <= got
    assert len([g for g in got if g[0] == "u3" and g[1] == date(2026, 11, 9)]) == 3
    assert ("u5", DAY, "MORNING") in got  # u3 เพิ่งขึ้น 3 เวรต่อกัน จึงต้องเป็น u5


def test_replacement_never_works_the_morning_after_a_night():
    """ไม่มีแถวกฎพักไม่พอ: คนที่เพิ่งลงเวรดึกต้องไม่ถูกเลือกมาแทนเวรเช้า"""
    base = _request(["u0", "u4", "u5"]).model_dump()
    night = {"assignment_id": "n", "user_id": "u3", "date": date(2026, 11, 9), "shift_type_code": "NIGHT"}
    request = ScheduleSuggestRequest(**{**base, "fixed_assignments": [*base["fixed_assignments"], night]})
    assert solve_schedule(request).status == "INFEASIBLE"


def test_first_morning_skips_whoever_worked_the_last_night_of_the_previous_month():
    base = _request([]).model_dump()
    first = date(2026, 11, 1)
    request = ScheduleSuggestRequest(**{
        **base, "fixed_assignments": [], "resolve_window": None, "keep_assigned_in_window": False,
        "required_fte": [{"date": first, "shift_type_code": "MORNING", "rn": 5, "pn": 0, "na": 0}],
        "adjacent_assignments": [{"assignment_id": "o", "user_id": "u2", "date": date(2026, 10, 31), "shift_type_code": "NIGHT"}],
    })
    got = {a.user_id for a in solve_schedule(request).assignments if a.date == first and a.shift_type_code == "MORNING"}
    assert got == {"u0", "u1", "u3", "u4", "u5"}
