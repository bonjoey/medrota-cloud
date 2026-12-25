"""FR-AI03 — การจำกัดสิทธิ์ดูคะแนนรายบุคคล (Ethical Guardrails) บังคับที่ NestJS ก่อนเรียกมาถึงที่นี่"""
from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter

from app.schemas import FatigueBatchRequest, FatigueScoreResult
from app.scoring.fatigue import ShiftRecord, compute_fatigue_score

router = APIRouter(prefix="/fatigue-score", tags=["fatigue"])


@router.post("/batch")
def score_batch(request: FatigueBatchRequest) -> list[FatigueScoreResult]:
    results = []
    for person in request.people:
        records = [ShiftRecord(**s.model_dump()) for s in person.shifts]
        day = request.start_date
        while day <= request.end_date:
            results.append(
                compute_fatigue_score(
                    user_id=person.user_id,
                    as_of=day,
                    records=records,
                    ward_type=person.ward_type,
                    weights=request.weights,
                    thresholds=request.thresholds,
                )
            )
            day += timedelta(days=1)
    return results
