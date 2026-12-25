from datetime import date, timedelta

import numpy as np
import pytest

from app.forecasting.demand import NotEnoughHistory, forecast, staff_required
from app.schemas import ForecastRequest, StaffingStandard

STANDARD = StaffingStandard(
    patients_per_nurse={"MORNING": 5, "NIGHT": 8}, skill_mix={"RN": 60, "PN": 25, "NA": 15}, min_per_shift=2
)
START = date(2024, 1, 1)


def request(days: int, fn, **kw) -> ForecastRequest:
    history = [{"date": START + timedelta(days=i), "adc": fn(i)} for i in range(days)]
    return ForecastRequest(ward_id="w", history=history, standard=kw.pop("standard", STANDARD), **kw)


def weekly(i: int) -> float:
    noise = np.random.default_rng(i).normal(0, 0.6)
    return 20 + (4 if (START + timedelta(days=i)).weekday() < 5 else -5) + noise


def test_model_learns_weekly_pattern_and_beats_baseline():
    r = forecast(request(730, weekly, horizon_days=30))
    assert r.model_version.startswith("lightgbm")
    assert r.metrics.mape < r.metrics.baseline_mape * 0.8  # เกณฑ์ PRD: ดีกว่าฐาน >= 20%
    assert r.metrics.p90_coverage >= 85
    assert r.points[0].date == START + timedelta(days=730)
    assert all(p.p90 >= p.p50 for p in r.points)
    assert abs(sum(r.feature_importance.values()) - 1) < 0.01


def test_falls_back_when_model_cannot_beat_baseline_or_history_is_short():
    noise = forecast(request(730, lambda i: 20 + np.random.default_rng(i).normal(0, 3)))
    if noise.model_version.startswith("baseline"):
        assert noise.metrics.mape == noise.metrics.baseline_mape
    short = forecast(request(90, weekly))
    assert short.model_version.startswith("baseline")
    assert any("ยังไม่พอ" in w for w in short.warnings)
    with pytest.raises(NotEnoughHistory):
        forecast(request(20, weekly))


def test_missing_days_are_reported():
    req = request(120, weekly)
    req.history = [h for i, h in enumerate(req.history) if i not in (50, 51)]
    assert any("ขาด 2 วัน" in w for w in forecast(req).warnings)


def test_p90_plan_needs_at_least_as_many_people():
    p50 = forecast(request(200, weekly))
    p90 = forecast(request(200, weekly, standard=STANDARD.model_copy(update={"plan_level": "P90"})))
    total = lambda r: sum(sum(s.values()) for p in r.points for s in p.required.values())
    assert total(p90) >= total(p50)


@pytest.mark.parametrize("patients,total", [(0, 2), (10, 2), (10.1, 3), (25, 5)])
def test_staffing_rounds_up_and_keeps_rn(patients, total):
    s = staff_required(patients, STANDARD)["MORNING"]
    assert sum(s.values()) == total
    assert s["RN"] >= 1 and min(s.values()) >= 0


def test_invalid_skill_mix_rejected():
    with pytest.raises(ValueError):
        StaffingStandard(patients_per_nurse={"M": 5}, skill_mix={"RN": 60, "PN": 25, "NA": 5})
