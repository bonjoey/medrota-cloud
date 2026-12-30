FROM python:3.12-slim

WORKDIR /app

# LightGBM (FR-AI02) โหลด libgomp.so.1 ของระบบ ซึ่ง image แบบ slim ไม่มีมาให้
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY dual.py ./

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
