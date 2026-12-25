from fastapi import Depends, FastAPI

from app.auth import require_service_token
from app.routers import fatigue, forecast, schedule

app = FastAPI(
    title="MedRota Cloud — AI Service",
    description=(
        "FR-AI01 Scheduling Engine (CP-SAT), FR-AI02 Demand Forecasting, "
        "FR-AI03 Fatigue Scoring — ดู ADR-0002 สำหรับขอบเขตเทียบกับ NestJS apps/api"
    ),
    version="0.1.0",
)

for module in (schedule, forecast, fatigue):
    app.include_router(module.router, prefix="/api/v1/ai", dependencies=[Depends(require_service_token)])


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
