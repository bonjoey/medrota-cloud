"""
FR-AI02 — คาดการณ์ผู้ป่วยรายวันและแปลงเป็นกำลังคน (MVP 5)

- LightGBM Quantile (P50/P90) บน Feature เชิงปฏิทิน + ค่าเฉลี่ยย้อนหลัง + การรับผู้ป่วยที่นัดไว้
- ทำนายตรงทุกระยะ 1..60 วัน: ทุก Feature เป็นค่าที่รู้แล้ว ณ วันที่ทำนาย จึงไม่มีข้อมูลอนาคตรั่ว
- วัดผลย้อนหลัง (backtest) ทุกครั้ง และใช้ LightGBM เฉพาะเมื่อชนะค่าเฉลี่ย 4 สัปดาห์จริง (RK-07)
"""
from __future__ import annotations

import math
from datetime import date, timedelta

import lightgbm as lgb
import numpy as np
import pandas as pd

from app.schemas import (
    ForecastMetrics,
    ForecastPoint,
    ForecastRequest,
    ForecastResponse,
    StaffingStandard,
)

MIN_HISTORY_DAYS = 28
MIN_MODEL_DAYS = 365
BACKTEST_HORIZON = 30
TARGET_MAPE = {"ICU": 20.0, "ER": 20.0}
DEFAULT_TARGET_MAPE = 15.0
FEATURES = {
    "horizon": "ระยะที่ทำนายล่วงหน้า",
    "recent7": "ผู้ป่วยเฉลี่ย 7 วันล่าสุด",
    "recent_dow": "ผู้ป่วยวันเดียวกันของสัปดาห์ (4 สัปดาห์)",
    "last_year": "ช่วงเดียวกันของปีก่อน",
    "dow": "วันในสัปดาห์",
    "season_sin": "ฤดูกาล",
    "season_cos": "ฤดูกาล",
    "holiday": "วันหยุดราชการ",
    "holiday_near": "ใกล้วันหยุดราชการ",
    "long_break": "วันหยุดยาว",
    "planned": "นัดรับผู้ป่วยล่วงหน้า",
}


class NotEnoughHistory(ValueError):
    pass


class _Series:
    """อนุกรมรายวันต่อเนื่อง — เติมช่องว่างสั้น ๆ เพื่อคำนวณ Feature แต่ไม่ใช้วันที่เติมเป็นคำตอบ"""

    def __init__(self, request: ForecastRequest):
        raw = pd.Series({p.date: p.adc for p in request.history}, dtype=float).sort_index()
        if raw.empty:
            raise NotEnoughHistory("ไม่มีข้อมูลผู้ป่วยย้อนหลัง")
        self.start: date = raw.index[0]
        self.end: date = raw.index[-1]
        days = [self.start + timedelta(days=i) for i in range((self.end - self.start).days + 1)]
        self.actual = raw.reindex(days).to_numpy()
        self.filled = pd.Series(self.actual).interpolate(limit_direction="both").to_numpy()
        self.missing_days = int(np.isnan(self.actual).sum())
        self.holidays = set(request.holidays)
        planned = request.planned_admissions
        self.planned = planned
        self.planned_mean = float(np.mean(list(planned.values()))) if planned else 0.0

    def index(self, d: date) -> int:
        return (d - self.start).days

    def is_off(self, d: date) -> bool:
        return d in self.holidays or d.weekday() >= 5

    def _break_length(self, d: date) -> int:
        if not self.is_off(d):
            return 0
        n = 1
        for step in (-1, 1):
            x = d + timedelta(days=step)
            while self.is_off(x) and n < 10:
                n += 1
                x += timedelta(days=step)
        return n

    def level(self, origin: int) -> float:
        """ฐานของระดับผู้ป่วย: เฉลี่ย 28 วันล่าสุดนับถึงวันที่ทำนาย (= แบบจำลองฐานใน PRD)"""
        return max(float(self.filled[max(0, origin - 27) : origin + 1].mean()), 0.1)

    def row(self, origin: int, h: int) -> list[float]:
        target = self.start + timedelta(days=origin + h)
        level = self.level(origin)
        same_dow = [origin + h - 7 * k for k in range(1, 14)]
        same_dow = [i for i in same_dow if 0 <= i <= origin][:4]
        ly = [i for i in range(origin + h - 364 - 3, origin + h - 364 + 4) if 0 <= i <= origin]
        ly_level = [i for i in range(origin - 364 - 27, origin - 364 + 1) if i >= 0]
        last_year = (
            float(self.filled[ly].mean() / max(self.filled[ly_level].mean(), 0.1)) if len(ly) == 7 and ly_level else math.nan
        )
        angle = 2 * math.pi * target.timetuple().tm_yday / 365.25
        near = any((target + timedelta(days=k)) in self.holidays for k in (-2, -1, 1, 2))
        planned = self.planned.get(target)
        return [
            h,
            float(self.filled[max(0, origin - 6) : origin + 1].mean()) / level,
            float(self.filled[same_dow].mean()) / level if same_dow else 1.0,
            last_year,
            target.weekday(),
            math.sin(angle),
            math.cos(angle),
            float(target in self.holidays),
            float(near),
            float(self._break_length(target)),
            planned / self.planned_mean if planned is not None and self.planned_mean > 0 else math.nan,
        ]


def _fit(series: _Series, last_known: int, horizon: int) -> dict[float, lgb.Booster]:
    """ฝึกด้วยคู่ (วันที่ทำนาย, ระยะ) ที่ "คำตอบ" เกิดขึ้นไม่เกิน last_known เท่านั้น"""
    x, y = [], []
    for origin in range(27, last_known, 3):
        level = series.level(origin)
        for h in range(1, min(horizon, last_known - origin) + 1, 2):
            actual = series.actual[origin + h]
            if not np.isnan(actual):
                x.append(series.row(origin, h))
                y.append(actual / level)
    data = lgb.Dataset(np.array(x), label=np.array(y), free_raw_data=False)
    params = {
        "objective": "quantile",
        "learning_rate": 0.05,
        "num_leaves": 15,
        "min_data_in_leaf": 40,
        "feature_fraction": 0.8,
        "bagging_fraction": 0.8,
        "bagging_freq": 1,
        "lambda_l2": 1.0,
        "verbosity": -1,
        "seed": 7,
        "deterministic": True,
        "num_threads": 2,
    }
    return {q: lgb.train({**params, "alpha": q}, data, num_boost_round=160) for q in (0.5, 0.9)}


def _predict(series: _Series, models: dict[float, lgb.Booster], origin: int, horizon: int) -> tuple[np.ndarray, np.ndarray]:
    rows = np.array([series.row(origin, h) for h in range(1, horizon + 1)])
    level = series.level(origin)
    p50 = np.maximum(models[0.5].predict(rows) * level, 0)
    return p50, np.maximum(models[0.9].predict(rows) * level, p50)


def _baseline(series: _Series, origin: int, horizon: int) -> tuple[np.ndarray, np.ndarray]:
    window = series.filled[max(0, origin - 27) : origin + 1]
    p50 = np.full(horizon, window.mean())
    return p50, np.full(horizon, window.mean() + 1.2816 * window.std())


def _mape(actual: np.ndarray, predicted: np.ndarray) -> float:
    ok = ~np.isnan(actual) & (actual > 0)
    return float(np.mean(np.abs(actual[ok] - predicted[ok]) / actual[ok]) * 100) if ok.any() else math.nan


def _coverage_scale(actual: np.ndarray, p90: np.ndarray) -> float:
    """ปรับเส้น P90 ให้ค่าจริงอยู่ใต้เส้น 90% จากช่วงที่โมเดลไม่เคยเห็น (Conformal)"""
    ok = ~np.isnan(actual) & (p90 > 0)
    if ok.sum() < 20:
        return 1.0
    return float(np.clip(np.quantile(actual[ok] / p90[ok], 0.9), 0.9, 1.6))


def staff_required(patients: float, standard: StaffingStandard) -> dict[str, dict[str, int]]:
    """จำนวนคนต่อเวรแยกระดับ จากอัตราส่วนผู้ป่วยต่อพยาบาลและ Skill Mix — ปัดขึ้น และมี RN อย่างน้อย 1 คนเสมอ"""
    out = {}
    for code, ratio in standard.patients_per_nurse.items():
        total = max(standard.min_per_shift, math.ceil(round(patients / ratio, 6)), 1)
        rn = max(1, min(total, math.ceil(round(total * standard.skill_mix["RN"] / 100, 6))))
        rest = total - rn
        other = standard.skill_mix["PN"] + standard.skill_mix["NA"]
        pn = round(rest * standard.skill_mix["PN"] / other) if other else 0
        if not other:
            rn, rest = total, 0
        out[code] = {"RN": rn, "PN": pn, "NA": rest - pn}
    return out


def forecast(request: ForecastRequest) -> ForecastResponse:
    series = _Series(request)
    history_days = len(series.actual)
    if history_days < MIN_HISTORY_DAYS:
        raise NotEnoughHistory(f"มีข้อมูลย้อนหลัง {history_days} วัน ต้องมีอย่างน้อย {MIN_HISTORY_DAYS} วัน")

    last = history_days - 1
    horizon = request.horizon_days
    warnings: list[str] = []
    if series.missing_days:
        warnings.append(f"ข้อมูลขาด {series.missing_days} วันจาก {history_days} วัน")

    # Backtest 6 ช่วง ช่วงละ 30 วัน: 3 ช่วงเก่าใช้ปรับ P90, 3 ช่วงล่าสุดใช้รายงานผล (ไม่ปนกัน)
    folds = [last - BACKTEST_HORIZON * k for k in range(6, 0, -1)]
    folds = [o for o in folds if o >= MIN_HISTORY_DAYS - 1]
    use_model = history_days >= MIN_MODEL_DAYS + BACKTEST_HORIZON * 6
    actuals = [series.actual[o + 1 : o + 1 + BACKTEST_HORIZON] for o in folds]
    base = [_baseline(series, o, BACKTEST_HORIZON) for o in folds]
    test = slice(-3, None)

    def summarize(predictions: list[tuple[np.ndarray, np.ndarray]]) -> tuple[float, float, float]:
        split = max(len(folds) - 3, 0)
        scale = (
            _coverage_scale(np.concatenate(actuals[:split]), np.concatenate([p[1] for p in predictions[:split]]))
            if split
            else 1.0
        )
        y = np.concatenate(actuals[test])
        p50 = np.concatenate([p[0] for p in predictions[test]])
        p90 = np.maximum(np.concatenate([p[1] for p in predictions[test]]) * scale, p50)
        ok = ~np.isnan(y)
        return _mape(y, p50), float(np.mean(y[ok] <= p90[ok]) * 100) if ok.any() else math.nan, scale

    mape = baseline_mape = coverage = math.nan
    scale = 1.0
    if folds:
        baseline_mape, coverage, scale = summarize(base)
        mape = baseline_mape
    importance: dict[str, float] = {}
    version = "baseline-mean28-v1"
    p50, p90 = _baseline(series, last, horizon)

    if use_model:
        predictions = [_predict(series, _fit(series, o, BACKTEST_HORIZON), o, BACKTEST_HORIZON) for o in folds]
        model_mape, model_coverage, model_scale = summarize(predictions)
        if model_mape < baseline_mape:
            models = _fit(series, last, horizon)
            p50, p90 = _predict(series, models, last, horizon)
            mape, coverage, scale, version = model_mape, model_coverage, model_scale, "lightgbm-quantile-v1"
            gain = models[0.5].feature_importance("gain")
            for (_, name), g in zip(FEATURES.items(), gain / max(gain.sum(), 1e-9)):
                importance[name] = round(importance.get(name, 0.0) + float(g), 4)
        else:
            warnings.append("LightGBM ยังไม่ดีกว่าค่าเฉลี่ย 4 สัปดาห์ จึงใช้ค่าเฉลี่ยแทน")
    else:
        warnings.append(
            f"ข้อมูลย้อนหลัง {history_days} วันยังไม่พอสำหรับโมเดล (ต้องการ {MIN_MODEL_DAYS + BACKTEST_HORIZON * 6} วัน) "
            "จึงใช้ค่าเฉลี่ย 4 สัปดาห์"
        )
    p90 = np.maximum(p90 * scale, p50)

    target = TARGET_MAPE.get(request.ward_type, DEFAULT_TARGET_MAPE)
    if math.isnan(mape):
        warnings.append("ข้อมูลยังไม่พอวัดความแม่นยำ")
    elif mape > target:
        warnings.append(f"ความคลาดเคลื่อน {mape:.1f}% สูงกว่าเกณฑ์ {target:.0f}%")

    if not math.isnan(coverage) and coverage < 90:
        warnings.append(f"ค่าจริงอยู่ใต้เส้น P90 เพียง {coverage:.0f}% ของวัน (เกณฑ์ 90%) ควรเผื่อกำลังคนเพิ่ม")
    if importance and mape > baseline_mape * 0.8:
        warnings.append(f"แม่นกว่าค่าเฉลี่ย 4 สัปดาห์ {(1 - mape / baseline_mape) * 100:.0f}% ยังไม่ถึงเกณฑ์ 20%")

    points = []
    for i in range(horizon):
        patients = float(p90[i] if request.standard.plan_level == "P90" else p50[i])
        points.append(
            ForecastPoint(
                date=series.end + timedelta(days=i + 1),
                p50=round(float(p50[i]), 1),
                p90=round(float(p90[i]), 1),
                required=staff_required(patients, request.standard),
            )
        )

    clean = lambda v: None if math.isnan(v) else round(v, 1)
    return ForecastResponse(
        ward_id=request.ward_id,
        model_version=version,
        trained_through=series.end,
        points=points,
        metrics=ForecastMetrics(
            history_days=history_days,
            backtest_days=BACKTEST_HORIZON * min(len(folds), 3),
            mape=clean(mape),
            baseline_mape=clean(baseline_mape),
            p90_coverage=clean(coverage),
            target_mape=target,
        ),
        feature_importance=dict(sorted(importance.items(), key=lambda kv: -kv[1])),
        warnings=warnings,
    )
