"""FR-AI03 ชั้นที่ 1 — ต้องตรวจจับ Quick Return และชุดเวรดึกเกินเกณฑ์ได้ครบถ้วน"""
from datetime import date, datetime, timedelta

import pytest

from app.scoring.fatigue import ShiftRecord, compute_fatigue_score

D = date(2026, 1, 20)


def shift(days_ago: int, kind: str, **kw) -> ShiftRecord:
    d = D - timedelta(days=days_ago)
    base = datetime.combine(d, datetime.min.time())
    # ดึก = 00:00-08:00 ของเช้าวันถัดไป ตรงกับที่ Solver ตีความ
    start = {"M": 8, "A": 16, "N": 24}[kind]
    return ShiftRecord(d, base + timedelta(hours=start), base + timedelta(hours=start + 8), kind == "N", **kw)


def score(records, ward="GENERAL", **kw):
    return compute_fatigue_score("u", D, records, ward_type=ward, **kw)


@pytest.mark.parametrize("ward", ["ICU", "ER", "GENERAL", "OTHER"])
@pytest.mark.parametrize("nights,level", [(3, "NORMAL"), (4, "WARNING"), (6, "CRITICAL")])
def test_night_runs_always_detected(ward, nights, level):
    r = score([shift(i, "N") for i in range(nights)], ward)
    assert r.factors.consecutive_night_shifts == nights
    assert r.risk_level == level
    assert any("เวรดึกติดกัน" in c for c in r.causes)


def test_consecutive_nights_are_not_quick_returns():
    assert score([shift(1, "N"), shift(0, "N")]).factors.quick_return_count == 0


@pytest.mark.parametrize("a,b", [("N", "M"), ("N", "A"), ("A", "M")])
def test_quick_return_detected_from_real_rest(a, b):
    assert score([shift(1, a), shift(0, b)]).factors.quick_return_count == 1


def test_three_quick_returns_warn():
    r = score([shift(5, "A"), shift(4, "M"), shift(3, "A"), shift(2, "M"), shift(1, "A"), shift(0, "M")])
    assert r.factors.quick_return_count == 3
    assert r.risk_level != "NORMAL"


def test_forward_rotation_scores_lower_than_backward():
    forward = score([shift(4, "M"), shift(2, "A"), shift(0, "N")])
    backward = score([shift(4, "N"), shift(2, "A"), shift(0, "M")])
    assert forward.factors.backward_rotation_count == 0
    assert backward.factors.backward_rotation_count == 2


def test_circadian_hours_and_recovery():
    r = score([shift(5, "N"), shift(4, "N")])
    assert r.factors.circadian_low_hours == 8
    assert r.factors.recovery_days == 4


def test_estimate_and_empty():
    assert score([shift(3, "M", is_estimate=True)]).is_estimate is True
    empty = score([])
    assert (empty.score, empty.risk_level, empty.causes) == (0, "NORMAL", [])


def test_custom_thresholds():
    records = [shift(i, "N") for i in range(3)]
    assert score(records, thresholds={"GENERAL": {"WARNING": 10, "CRITICAL": 20}}).risk_level == "CRITICAL"
