import subprocess
import sys


def test_service_starts_without_heavy_libraries():
    """Vercel ปิดบริการที่เปิดพอร์ตไม่ทันราว 25 วินาที ไลบรารีหนักต้องโหลดตอนใช้จริงเท่านั้น"""
    code = "import sys, app.main; print([m for m in ('ortools', 'pandas', 'numpy', 'lightgbm', 'sklearn') if m in sys.modules])"
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    assert out.stdout.strip() == "[]"
