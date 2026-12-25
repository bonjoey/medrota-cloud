"""วงจรปิดของ AI: FR-AI02 (กำลังคน) และ FR-AI03 (ความเหนื่อยล้า) ต้องมีผลกับตารางจริง"""
from collections import Counter
from datetime import date

from app.schemas import RequiredFte, ScheduleSuggestRequest, SchedulingRule, StaffMember
from app.solver.constraint_model import solve_schedule

SHIFTS = [
    {"code": "MORNING", "startTime": "08:00", "endTime": "16:00", "crossesMidnight": False},
    {"code": "NIGHT", "startTime": "00:00", "endTime": "08:00", "crossesMidnight": True},
]
DAYS = [date(2026, 2, i) for i in range(1, 29)]


def solve(levels: str, need: dict[str, tuple[int, int, int]], **kw):
    staff = [StaffMember(user_id=f"u{i}", position_level=lv, ward_id="w") for i, lv in enumerate(levels.split())]
    fte = [
        RequiredFte(date=d, shift_type_code=sc, rn=n[0], pn=n[1], na=n[2]) for d in DAYS for sc, n in need.items()
    ]
    return solve_schedule(
        ScheduleSuggestRequest(
            hospital_id="h", ward_id="w", month=2, year=2026, staff=staff, shift_types=SHIFTS,
            rules=[
                SchedulingRule(rule_key="MIN_REST_HOURS", rule_type="HARD", parameters={}),
                SchedulingRule(
                    rule_key="MAX_CONSECUTIVE_NIGHT_SHIFTS", rule_type="HARD",
                    parameters={"shiftCode": "NIGHT", "maxConsecutiveDays": 3},
                ),
            ],
            required_fte=fte, time_limit_seconds=10, **kw,
        )
    )  # fmt: skip


def test_forecast_demand_met_by_level_without_overstaffing():
    levels = "RN RN RN RN RN PN PN NA"
    r = solve(levels, {"MORNING": (1, 1, 1), "NIGHT": (1, 0, 0)}, max_hours_per_month=184)
    assert r.status != "INFEASIBLE"
    level = {f"u{i}": lv for i, lv in enumerate(levels.split())}
    for d in DAYS:
        morning = Counter(level[a.user_id] for a in r.assignments if a.date == d and a.shift_type_code == "MORNING")
        assert morning["RN"] >= 1 and morning["RN"] + morning["PN"] >= 2 and sum(morning.values()) == 3
    assert max(Counter(a.user_id for a in r.assignments).values()) * 8 <= 184


def test_not_enough_people_reports_forecast_or_hours():
    r = solve("RN RN", {"MORNING": (2, 0, 0), "NIGHT": (1, 0, 0)})
    assert r.status == "INFEASIBLE"
    assert "FORECAST_DEMAND" in r.infeasible_reason.conflicting_rule_keys


def test_tired_nurse_gets_relief_early_in_month_and_score_stays_private():
    r = solve("RN RN RN RN RN RN", {"MORNING": (1, 0, 0), "NIGHT": (1, 0, 0)}, fatigue_scores={"u0": 85})
    early = Counter(a.user_id for a in r.assignments if a.date.day <= 14)
    nights = Counter(a.user_id for a in r.assignments if a.date.day <= 14 and a.shift_type_code == "NIGHT")
    assert nights["u0"] == 0
    assert early["u0"] <= min(early[f"u{i}"] for i in range(1, 6))
    assert not any("เหนื่อย" in reason or "85" in reason for a in r.assignments for reason in a.reasons)
