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
