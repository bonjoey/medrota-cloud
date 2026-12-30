"""FR-AI02 — NestJS เป็นเจ้าของข้อมูล (ADR-0002) จึงส่งข้อมูลย้อนหลังมาครบใน body"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.schemas import ForecastRequest, ForecastResponse

router = APIRouter(prefix="/forecast", tags=["forecast"])


@router.post("")
def create_forecast(request: ForecastRequest) -> ForecastResponse:
    # โหลดตอนใช้จริง เพราะ LightGBM ทำให้บริการเปิดช้า ซึ่งการตรวจกฎเวรไม่ต้องใช้
    try:
        from app.forecasting.demand import NotEnoughHistory, forecast
    except ModuleNotFoundError as exc:
        # ชุดเล็กบน Vercel (Dockerfile.web) ไม่มี LightGBM ใช้ 422 เพราะ apps/api ส่งข้อความต่อให้ผู้ใช้
        raise HTTPException(
            status_code=422, detail="การคาดการณ์กำลังคนยังใช้บนระบบ Cloud นี้ไม่ได้ ส่วนอื่นใช้งานได้ตามปกติ"
        ) from exc

    try:
        return forecast(request)
    except NotEnoughHistory as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
