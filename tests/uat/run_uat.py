"""ชุดทดสอบ UAT อัตโนมัติ กดผ่านหน้าจอจริงตามรายการทดสอบ (ดู docs/uat-data.md)

ต้องเริ่มจากฐานข้อมูลใหม่ที่รัน seed-uat แล้ว เพราะการทดสอบอนุมัติและแก้ไขข้อมูลจริงในระบบ
ห้ามรันกับระบบที่มีข้อมูลจริง

  pip install playwright openpyxl && playwright install chromium
  python tests/uat/run_uat.py --base http://localhost:3000 --out uat-result
"""
import argparse
import csv
import json
import os
import re
import subprocess
import sys
import time
import traceback
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = ROOT / 'docs/samples/uat'
ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://localhost:3000')
ap.add_argument('--out', default='uat-result')
ap.add_argument('--password', default=os.environ.get('UAT_PASSWORD', 'Nurse1234'))
ap.add_argument('--chrome', default=os.environ.get('CHROME_PATH'))
args = ap.parse_args()
OUT = Path(args.out)
(OUT / 'shots').mkdir(parents=True, exist_ok=True)
S, A, H, N = 'UAT-SUPER', 'UAT-ADMIN', 'MED1-01', 'MED1-02'
JAN = 'มกราคม 2570'
MED1, MED2, SURG = 'หอผู้ป่วยอายุรกรรม 1', 'หอผู้ป่วยอายุรกรรม 2', 'หอผู้ป่วยศัลยกรรม'

TESTS = {}
results = []
state = {}


def test(no, user=None):
    def deco(fn):
        TESTS[no] = (fn, user)
        return fn
    return deco


class Run:
    """ตัวช่วยของข้อทดสอบหนึ่งข้อ: เปิดหน้า ถ่ายภาพ และยืนยันผล"""

    def __init__(self, no, browser, sessions):
        self.no, self.browser, self.sessions, self.shots = no, browser, sessions, []
        self.page = None

    def fresh(self, **kw):
        ctx = self.browser.new_context(**{'viewport': {'width': 1440, 'height': 900}, 'timezone_id': 'Asia/Bangkok', 'locale': 'th-TH', 'accept_downloads': True, **kw})
        self.page = ctx.new_page()
        self.page.set_default_timeout(20000)
        expect.set_options(timeout=20000)
        return self.page

    def submit_login(self, code, password=None):
        g = self.page
        g.goto(args.base + '/login')
        g.wait_for_load_state('networkidle')
        g.fill('#employeeCodeOrEmail', code)
        g.fill('#password', password or args.password)
        with g.expect_response(lambda r: '/auth/login' in r.url):
            g.click('button[type=submit]')
        g.wait_for_timeout(600)

    def login(self, code, password=None):
        if code not in self.sessions:
            self.fresh()
            self.submit_login(code, password)
            self.page.wait_for_url('**/dashboard')
            self.sessions[code] = self.page
        self.page = self.sessions[code]
        return self.page

    def open(self, path):
        self.page.goto(args.base + path)
        self.page.wait_for_load_state('networkidle')
        self.page.wait_for_timeout(300)
        return self.page

    def shot(self, target=None):
        if target is not None:
            target.scroll_into_view_if_needed()
        self.page.wait_for_timeout(350)
        f = f'{self.no:02d}-{len(self.shots) + 1}.png'
        self.page.screenshot(path=OUT / 'shots' / f)
        self.shots.append(f)


def field(scope, label):
    box = scope.locator('div.space-y-1').filter(has=(scope if hasattr(scope, 'goto') else scope.page).locator('label', has_text=re.compile('^' + re.escape(label)))).last
    return box.locator('input, select, textarea').first


def modal(g):
    return g.locator('div.fixed.inset-0').last


def btn(scope, name, exact=True):
    return scope.get_by_role('button', name=name, exact=exact and isinstance(name, str))


def set_period(g, month, year_be):
    g.get_by_label('เดือน', exact=True).select_option(label=month)
    g.get_by_label('ปี', exact=True).select_option(label=str(year_be))
    g.wait_for_load_state('networkidle')
    g.wait_for_timeout(500)


def open_schedule(t, ward, month=JAN):
    g = t.open('/schedules')
    g.locator('tbody tr').filter(has_text=ward).filter(has_text=month).get_by_role('link').click()
    g.wait_for_url('**/schedules/*')
    btn(g, 'ตรวจกฎการจัดเวร').wait_for()
    g.locator('tbody td button').first.wait_for()
    return g


def status(g):
    return g.locator('main span.rounded-full').first.inner_text()


def check_rules(g):
    with g.expect_response(lambda r: 'check-conflicts' in r.url):
        btn(g, 'ตรวจกฎการจัดเวร').click()
    g.get_by_text(re.compile('ไม่พบความขัดแย้ง|พบความขัดแย้ง')).first.wait_for()
    g.wait_for_timeout(300)
    return [x.strip() for x in g.locator('[aria-label="รายการขัดแย้ง"] > li').all_inner_texts()]


def grid(g):
    """{(ชื่อ, วันที่): เวร} จากป้ายของแต่ละช่องในตาราง"""
    cells = {}
    for label in g.locator('tbody td button[aria-label]').evaluate_all('els => els.map(e => e.getAttribute("aria-label"))'):
        m = re.match(r'(.+) วันที่ (\d+) (.*)$', label)
        if m:
            cells[(m[1], int(m[2]))] = re.sub(r'^(?:ลา\S+ \+ )?(เวร\S+).*', r'\1', m[3])
    return cells


def shifts_only(cells):
    return {k: v for k, v in cells.items() if v.startswith('เวร')}


def nav_links(g):
    closed = g.locator('nav[aria-label="เมนูหลัก"] button[aria-expanded="false"]')
    while closed.count():
        closed.first.click()
        g.wait_for_timeout(100)
    return g.locator('nav[aria-label="เมนูหลัก"] a').all_inner_texts()


def names(t):
    """รหัส → ชื่อ จากหน้าผู้ใช้งาน"""
    if 'names' not in state:
        keep = t.page
        t.login(S)
        g = t.open('/users')
        g.locator('tbody tr').first.wait_for()
        state['names'] = dict(g.locator('tbody tr').evaluate_all('rs => rs.map(r => [r.cells[0].innerText.trim(), r.cells[1].innerText.trim()])'))
        t.page = keep
    return state['names']


# ---------- เข้าระบบ ----------
@test(1, S)
def _(t):
    links = nav_links(t.open('/dashboard'))
    need = ['ตารางเวร', 'ตรวจและเบิก OT', 'ภาพรวมผู้บริหาร', 'ผู้ใช้งาน', 'ตั้งค่าโรงพยาบาล']
    t.shot()
    assert all(x in links for x in need), links
    return f'เห็นเมนู {len(links)} รายการ รวมตั้งค่าโรงพยาบาล'


@test(2, N)
def _(t):
    links = nav_links(t.open('/dashboard'))
    t.shot()
    bad = [x for x in ['ผู้ใช้งาน', 'ตรวจและเบิก OT', 'ภาพรวมผู้บริหาร'] if x in links]
    assert not bad, bad
    return f'เห็นเมนู {len(links)} รายการ ไม่มี 3 เมนูที่ห้าม'


@test(3)
def _(t):
    t.fresh()
    for _i in range(5):
        t.submit_login('MED2-02', 'WrongPass99')
    t.submit_login('MED2-02')
    msg = t.page.locator('form p.text-risk-critical').inner_text()
    t.shot()
    assert 'ล็อก' in msg, msg
    return msg


@test(4)
def _(t):
    t.fresh()
    t.submit_login('ER-04')
    t.shot()
    assert '/login' in t.page.url
    return 'ข้อความที่เห็น: ' + t.page.locator('form p.text-risk-critical').inner_text()


@test(5)
def _(t):
    g = t.fresh()
    t.submit_login('UAT-NEW')
    g.wait_for_url('**/change-password*')
    field(g, 'รหัสผ่านปัจจุบัน').fill(args.password)
    field(g, 'รหัสผ่านใหม่').fill('abc')
    field(g, 'ยืนยันรหัสผ่านใหม่').fill('abc')
    g.click('button[type=submit]')
    g.wait_for_timeout(600)
    t.shot()
    assert 'change-password' in g.url
    why = field(g, 'รหัสผ่านใหม่').evaluate('e => e.checkValidity()')
    assert why is False or g.locator('form .bg-red-50').count()
    return 'ถูกพามาหน้าเปลี่ยนรหัสผ่านทันที และ abc ถูกปฏิเสธ'


# ---------- ตั้งค่าระบบ ----------
@test(6, S)
def _(t):
    g = t.open('/users')
    btn(g, '+ เพิ่มผู้ใช้').click()
    m = modal(g)
    field(m, 'รหัสประจำตัว').fill('AUTO-01')
    field(m, 'ชื่อ-สกุล').fill('ทดสอบ อัตโนมัติ')
    field(m, 'เบอร์โทรศัพท์').fill('081-234-5678')
    field(m, 'รหัสผ่านเริ่มต้น').fill(args.password)
    btn(m, 'บันทึก').click()
    row = g.locator('tbody tr').filter(has_text='AUTO-01')
    row.wait_for()
    btn(row, 'แก้ไข').click()
    field(modal(g), 'ชื่อ-สกุล').fill('ทดสอบ แก้ชื่อแล้ว')
    btn(modal(g), 'บันทึก').click()
    expect(row).to_contain_text('ทดสอบ แก้ชื่อแล้ว')
    btn(row, 'ระงับ').click()
    btn(row, 'คืนสิทธิ์').wait_for()
    t.shot(row)
    btn(row, 'คืนสิทธิ์').click()
    btn(row, 'ระงับ').wait_for()
    t.shot(row)
    state.pop('names', None)
    return 'เพิ่ม AUTO-01 แก้ชื่อ ระงับ และคืนสิทธิ์ได้'


@test(7, H)
def _(t):
    g = t.open('/users')
    g.locator('tbody tr').first.wait_for()
    t.shot()
    assert btn(g, '+ เพิ่มผู้ใช้').count() == 0
    return f"เห็น {g.locator('tbody tr').count()} คน ไม่มีปุ่มเพิ่มผู้ใช้"


def try_delete(t, path, text):
    g = t.open(path)
    g.once('dialog', lambda d: d.accept())
    row = g.locator('tbody tr').filter(has_text=text).first
    btn(row, 'ลบ').click()
    msg = g.locator('main .bg-red-50').first
    msg.wait_for()
    t.shot(msg)
    assert row.count() == 1
    return msg.inner_text()


@test(8, S)
def _(t):
    return try_delete(t, '/wards', MED1)


@test(9, S)
def _(t):
    return try_delete(t, '/shift-types', 'เวรเช้า')


@test(10, S)
def _(t):
    g = t.open('/scheduling-rules')
    rows = g.locator('tbody tr')
    rows.first.wait_for()
    before = rows.count()
    btn(g, '+ เพิ่มกฎ').click()
    m = modal(g)
    field(m, 'ใช้กับหอผู้ป่วย').select_option(label=SURG)
    field(m, 'ประเภทเวร').select_option(index=1)
    field(m, 'จำนวนขั้นต่ำ').fill('1')
    btn(m, 'บันทึก').click()
    expect(rows).to_have_count(before + 1)
    row = rows.filter(has_text=SURG)
    btn(row, 'แก้ไข').click()
    field(modal(g), 'จำนวนขั้นต่ำ').fill('2')
    btn(modal(g), 'บันทึก').click()
    expect(row).to_contain_text('"min":2')
    t.shot(row)
    g.once('dialog', lambda d: d.accept())
    btn(row, 'ลบ').click()
    expect(rows).to_have_count(before)
    t.shot()
    return f'กฎเดิม {before} ข้อ เพิ่ม แก้ และลบแล้วกลับมาเท่าเดิม'


@test(11, S)
def _(t):
    g = t.open('/holidays')
    g.get_by_label('ปี', exact=True).select_option(label='2569')
    btn(g, 'เติมวันหยุดราชการ').click()
    items = g.locator('main ul li')
    items.first.wait_for()
    g.wait_for_timeout(1000)
    n = items.count()
    g.get_by_label('วันที่', exact=True).fill('2026-12-30')
    g.get_by_label('ชื่อวันหยุด').fill('วันหยุดทดสอบ')
    btn(g, 'เพิ่ม').click()
    mine = items.filter(has_text='วันหยุดทดสอบ')
    mine.wait_for()
    t.shot(mine)
    btn(mine, 'ลบ').click()
    expect(mine).to_have_count(0)
    assert n > 10, n
    return f'ปี 2569 มี {n} วัน เพิ่มและลบเองได้'


@test(12, S)
def _(t):
    g = t.open('/hospital-settings')
    f = field(g, 'ชื่อโรงพยาบาล')
    old = f.input_value()
    f.fill('โรงพยาบาลทดสอบ')
    g.locator('main button[type=submit]').click()
    g.locator('main .bg-green-50').wait_for()
    g.wait_for_timeout(800)
    now = 'โรงพยาบาลทดสอบ' in g.locator('header').inner_text()
    t.shot()
    f = field(g, 'ชื่อโรงพยาบาล')
    f.fill(old)
    g.locator('main button[type=submit]').click()
    g.locator('main .bg-green-50').wait_for()
    assert now, 'ชื่อที่มุมขวาบนไม่เปลี่ยนทันทีหลังบันทึก'
    return 'ชื่อที่มุมขวาบนเปลี่ยนทันทีหลังบันทึก'


@test(13, A)
def _(t):
    links = nav_links(t.open('/users'))
    t.shot()
    assert 'ผู้ใช้งาน' in links and 'ตั้งค่าโรงพยาบาล' not in links, links
    return 'เห็นเมนูตั้งค่าอื่น แต่ไม่มีตั้งค่าโรงพยาบาล'


# ---------- ตารางเวร ----------
@test(14, A)
def _(t):
    g = open_schedule(t, MED2)
    v = check_rules(g)
    t.shot()
    assert len(v) == 4 and sum('ธิดา มั่นคง' in x for x in v) == 3, v
    return 'พบ 4 ข้อ: ' + ' / '.join(v)


@test(15, A)
def _(t):
    g = open_schedule(t, MED2)
    send = btn(g, 'ส่งตรวจทาน')
    expect(send).to_be_disabled()
    g.get_by_text('ก่อน จึงจะส่งตรวจทานได้').wait_for()
    check_rules(g)
    expect(send).to_be_enabled()
    send.click()
    ok = btn(g, 'อนุมัติ')
    ok.wait_for()
    expect(ok).to_be_disabled()
    g.get_by_text('ยังอนุมัติไม่ได้ แก้ความขัดแย้งด้านล่าง').wait_for()
    assert len(check_rules(g)) == 4
    expect(ok).to_be_disabled()
    t.shot()
    sid = g.url.rsplit('/', 1)[1]
    code, body = g.evaluate("""async (id) => {
        const token = localStorage.getItem('accessToken');
        const r = await fetch(`/api/v1/schedules/${id}/approve`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
        return [r.status, await r.json()];
    }""", sid)
    assert code == 409, (code, body)
    return 'พบ 4 ข้อขัดแย้ง ปุ่มอนุมัติกดไม่ได้ และเรียก API ตรงก็ไม่ผ่าน: ' + body['message'][:200]


@test(16, A)
def _(t):
    g = open_schedule(t, MED2)
    g.once('dialog', lambda d: d.accept('ยังมีเวรที่ผิดกฎ 4 รายการ'))
    btn(g, 'ตีกลับไปแก้ไข').click()
    btn(g, 'ส่งตรวจทาน').wait_for()
    t.shot()
    assert status(g) == 'ร่าง', status(g)
    return 'สถานะ: ' + status(g)


def set_shift(g, name, day, shift):
    g.locator(f'tbody td button[aria-label^="{name} วันที่ {day} "]').click()
    pop = g.get_by_role('dialog').or_(g.locator('[aria-label="กำหนดเวร"], [aria-label="รายละเอียดเวร"]')).first
    pop.wait_for()
    if g.get_by_label('แก้ไขเวรนี้').count():
        g.get_by_label('แก้ไขเวรนี้').click()
    ed = g.locator('[aria-label="กำหนดเวร"]')
    ed.wait_for()
    btn(ed, shift).click()
    btn(ed, 'บันทึก 1 วัน').click()
    ed.wait_for(state='detached')
    g.wait_for_load_state('networkidle')


@test(17, A)
def _(t):
    g = open_schedule(t, MED2)
    set_shift(g, 'ธิดา มั่นคง', 12, 'วันหยุด')
    set_shift(g, 'ธิดา มั่นคง', 13, 'วันหยุด')
    c = grid(g)
    free = next(n for (n, d) in c if d == 20 and all(not c.get((n, x), '').startswith('เวร') for x in (19, 20, 21)))
    set_shift(g, free, 20, 'เวรเช้า')
    v = check_rules(g)
    t.shot()
    assert not v, v
    return f'เอาเวรดึกวันที่ 12–13 ของธิดาออก และเพิ่ม {free} เวรเช้าวันที่ 20 แล้วไม่พบข้อขัดแย้ง'


@test(18, A)
def _(t):
    g = open_schedule(t, MED2)
    btn(g, 'ดูประวัติการแก้ไข').click()
    item = g.locator('main ul.space-y-2 > li')
    item.first.wait_for()
    t.shot(item.first)
    logs = [x.replace('\n', ' ') for x in item.all_inner_texts()]
    who = names(t)['UAT-ADMIN']
    assert all(who in x for x in logs), logs
    assert any('ธิดา มั่นคง วันที่ 13 ม.ค.: เอาเวรดึกออก' in x for x in logs), logs
    assert any('รอตรวจทาน → ร่าง' in x for x in logs), logs
    return ' / '.join(logs[:3])


@test(19, A)
def _(t):
    g = open_schedule(t, 'ICU')
    ok = btn(g, 'อนุมัติ')
    expect(ok).to_be_disabled()
    assert check_rules(g) == []
    expect(ok).to_be_enabled()
    t.shot()
    # แก้เวรหลังตรวจ ผลตรวจเก่าต้องใช้ไม่ได้ แก้กลับเหมือนเดิมแล้วใช้ได้อีก
    (name, day), shift = next(iter(shifts_only(grid(g)).items()))
    set_shift(g, name, day, 'วันหยุด')
    expect(ok).to_be_disabled()
    g.get_by_text('ตารางเปลี่ยนหลังตรวจครั้งล่าสุด').wait_for()
    t.shot()
    set_shift(g, name, day, shift)
    expect(ok).to_be_enabled()
    assert check_rules(g) == []
    ok.click()
    btn(g, 'ประกาศใช้ตารางเวร').wait_for()
    t.shot()
    return 'สถานะ: ' + status(g)


@test(20, A)
def _(t):
    g = open_schedule(t, 'ER')
    btn(g, 'ประกาศใช้ตารางเวร').click()
    btn(g, 'ประกาศใช้ตารางเวร').wait_for(state='detached')
    g.wait_for_timeout(500)
    t.shot()
    assert 'ประกาศ' in status(g), status(g)
    return 'สถานะ: ' + status(g)


def create_schedule(g, ward):
    btn(g, '+ สร้างตารางเวรใหม่').click()
    m = modal(g)
    sel = field(m, 'หอผู้ป่วย')
    sel.select_option(value=sel.locator('option').filter(has_text=ward).first.get_attribute('value'))
    field(m, 'เดือน').select_option(label='มกราคม')
    field(m, 'ปี พ.ศ.').select_option(label='2570')
    m.locator('button[type=submit]').click()


@test(21, A)
def _(t):
    g = t.open('/schedules')
    create_schedule(g, 'ER')
    msg = modal(g).locator('.bg-red-50')
    msg.wait_for()
    t.shot()
    return msg.inner_text()


@test(22, A)
def _(t):
    g = open_schedule(t, 'ICU')
    head = lambda: len({d for _n, d in grid(g)})
    btn(g, 'เดือน').click()
    month = head()
    btn(g, 'สัปดาห์').click()
    g.wait_for_timeout(300)
    week = head()
    t.shot()
    btn(g, 'เดือน').click()
    g.get_by_label('เวร', exact=True).select_option(label='เวรดึก')
    g.wait_for_timeout(300)
    dim = g.locator('tbody .opacity-20').count()
    t.shot()
    assert month == 31 and week <= 7 and dim > 0, (month, week, dim)
    return f'มุมมองเดือน {month} วัน สัปดาห์แรก {week} วัน และกรองเวรดึกแล้วเวรอื่นจางลง'


def pdf_ok(t, path, words):
    assert path.read_bytes()[:4] == b'%PDF'
    try:
        text = subprocess.run(['pdftotext', '-layout', str(path), '-'], capture_output=True, text=True).stdout
        f = f'{t.no:02d}-{len(t.shots) + 1}'
        subprocess.run(['pdftoppm', '-r', '80', '-png', '-singlefile', str(path), str(OUT / 'shots' / f)], check=True)
        t.shots.append(f + '.png')
    except FileNotFoundError:
        return 'ไม่มีเครื่องมืออ่าน PDF ตรวจได้แค่ว่าเป็นไฟล์ PDF'
    assert any(w in text for w in words), text[:300]
    return 'PDF มีข้อความภาษาไทย'


def save(t, click, name):
    with t.page.expect_download(timeout=60000) as d:
        click()
    p = OUT / name
    d.value.save_as(p)
    return p


@test(23, A)
def _(t):
    import openpyxl
    g = open_schedule(t, MED1)
    t.shot()
    x = save(t, lambda: btn(g, 'ส่งออก Excel').click(), 'schedule.xlsx')
    ws = openpyxl.load_workbook(x).active
    thai = any(re.search('[ก-๙]', str(c.value)) for r in ws.iter_rows(max_row=8) for c in r if c.value)
    p = save(t, lambda: btn(g, 'ส่งออก PDF').click(), 'schedule.pdf')
    r = pdf_ok(t, p, ['อายุรกรรม', 'ตารางเวร'])
    assert thai
    return f'Excel {ws.max_row} แถว อ่านไทยได้ / {r}'


# ---------- คาดการณ์และ AI ----------
@test(24, A)
def _(t):
    g = t.open('/schedules')
    create_schedule(g, 'ศัลยกรรม')
    g.wait_for_timeout(1500)
    if '/schedules/' not in g.url:
        g = open_schedule(t, SURG)
    btn(g, 'ให้ AI จัดเวรให้').click()
    w = g.get_by_text('ยังไม่ได้กำหนดจำนวนคน')
    w.wait_for(timeout=60000)
    btn(g, 'ไม่ใช้').wait_for(timeout=120000)
    t.shot()
    msg = w.inner_text()
    btn(g, 'ไม่ใช้').click()
    assert 'เวรดึก' in msg and 'เวรบ่าย' in msg, msg
    return msg


@test(25, A)
def _(t):
    g = t.open('/forecast')
    btn(g, 'คาดการณ์ทุกหอ').click()
    n = g.locator('main .bg-green-50').first
    n.wait_for(timeout=240000)
    g.wait_for_timeout(1000)
    t.shot()
    g.locator('main summary').first.click()
    days = g.locator('details[open] tbody tr').count()
    t.shot(g.locator('details[open] tbody tr').first)
    assert '5 หอ' in n.inner_text() and days == 60, (n.inner_text(), days)
    return f'{n.inner_text()} ตารางรายวัน {days} วัน'


@test(26, A)
def _(t):
    g = open_schedule(t, SURG)
    t0 = time.time()
    btn(g, 'ให้ AI จัดเวรให้').click()
    btn(g, 'ใช้ผลเสนอนี้').wait_for(timeout=180000)
    sec = round(time.time() - t0)
    warned = g.get_by_text('ยังไม่ได้กำหนดจำนวนคน').count()
    t.shot()
    btn(g, 'ใช้ผลเสนอนี้').click()
    # ปุ่มเปลี่ยนเป็น "กำลังบันทึก..." ก่อน ต้องรอจนกรอบผลเสนอหายไปจึงถือว่าบันทึกเสร็จ
    g.get_by_text('ผลเสนอของ AI').wait_for(state='detached')
    g.locator('tbody td button').first.wait_for()
    g.wait_for_load_state('networkidle')
    v = check_rules(g)
    c = shifts_only(grid(g))
    t.shot()
    low = {s: min(sum(1 for (_n, d), x in c.items() if d == day and x == s) for day in range(1, 32)) for s in ('เวรเช้า', 'เวรบ่าย', 'เวรดึก')}
    assert not warned and not v and min(low.values()) >= 1, (warned, v, low)
    return f'ใช้เวลา {sec} วินาที ไม่มีคำเตือน ตรวจกฎผ่าน คนต่อเวรต่ำสุด ' + ' '.join(f'{k} {n}' for k, n in low.items())


@test(27, A)
def _(t):
    g = t.open('/forecast')
    btn(g, 'นำเข้าข้อมูลผู้ป่วย', exact=False).click()
    g.get_by_label('เลือกไฟล์ข้อมูลผู้ป่วย').set_input_files(SAMPLES / 'his-census-uat.csv')
    r = modal(g).get_by_text('ผลตรวจไฟล์')
    r.wait_for()
    t.shot()
    errs = modal(g).locator('ul li').all_inner_texts()
    rows = [re.search(r'แถว (\d+)', e)[1] for e in errs]
    msg = r.inner_text()
    assert 'ผิดพลาด 3 แถว' in msg and rows == ['4', '5', '6'], (msg, errs)
    save_b = modal(g).get_by_role('button', name=re.compile('^บันทึก'))
    assert save_b.inner_text() == 'บันทึก 2 แถว', save_b.inner_text()
    return msg + ' แถวที่ผิด ' + ', '.join(rows)


# ---------- หน้าของพยาบาล ----------
@test(28, N)
def _(t):
    g = t.open('/my-schedule')
    set_period(g, 'มกราคม', 2570)
    g.locator('tbody tr').first.wait_for()
    mine = {}
    for a, b in g.locator('tbody tr').evaluate_all('rs => rs.map(r => [r.cells[0].innerText, r.cells[1].innerText.trim()])'):
        mine[int(re.search(r'\d+', a)[0])] = b
    t.shot()
    t.open('/my-calendar')
    set_period(g, 'มกราคม', 2570)
    cal = {int(a): b for a, b in g.locator('main .min-h-16').evaluate_all('ds => ds.filter(d => d.querySelector("[title]")).map(d => [d.firstElementChild.innerText, d.querySelector("[title]").title.split(" ")[0]])')}
    t.shot()
    t.open('/department-schedule')
    btn(g, 'เดือน').click()
    btn(g, 'ถัดไป').click()
    g.get_by_text(JAN).wait_for()
    g.locator('tbody td button').first.wait_for()
    dep = {d: s for (n, d), s in shifts_only(grid(g)).items() if n == names(t)[N]}
    t.shot()
    assert mine == cal == dep, f'เวรของฉัน {len(mine)} ปฏิทิน {len(cal)} หน่วยงาน {len(dep)} ต่างกันวันที่ {[d for d in range(1, 32) if len({mine.get(d), cal.get(d), dep.get(d)}) > 1]}'
    return f'ตรงกันทั้ง 3 หน้า {len(mine)} เวร'


@test(29, N)
def _(t):
    g = t.open('/dashboard')
    bell = g.get_by_role('link', name=re.compile('การแจ้งเตือน ยังไม่อ่าน'))
    g.wait_for_timeout(800)
    label = bell.get_attribute('aria-label')
    bell.click()
    g.get_by_text('มีคนขอแลกเวรกับคุณ').wait_for()
    t.shot()
    assert 'ยังไม่อ่าน 1 ' in label, label
    return label + ': มีคนขอแลกเวรกับคุณ'


# ---------- แลกเวร ----------
def swap_card(g, a, b):
    return g.locator('main div.rounded-\\[10px\\]').filter(has_text=a).filter(has_text=b).first


@test(30, N)
def _(t):
    nm = names(t)
    g = t.open('/shift-swaps')
    btn(g, 'ตอบรับ').click()
    btn(g, 'ตอบรับ').wait_for(state='detached')
    g.wait_for_timeout(600)
    card = swap_card(g, nm['MED1-08'], nm[N])
    t.shot(card)
    assert 'รอหัวหน้าอนุมัติ' in card.inner_text(), card.inner_text()
    assert len(re.findall(r'ให้เวร\S+(?: \(OT\))? \d+ ม.ค.', card.inner_text())) == 2, card.inner_text()
    return card.inner_text().replace('\n', ' · ')


@test(31, H)
def _(t):
    nm = names(t)
    g = open_schedule(t, MED1)
    before = shifts_only(grid(g))
    t.open('/shift-swaps')
    card = swap_card(g, nm[N], nm['MED1-09'])
    t.shot(card)
    said = card.inner_text()
    btn(card, 'อนุมัติ').click()
    card.wait_for(state='detached')
    open_schedule(t, MED1)
    after = shifts_only(grid(g))
    t.shot()
    diff = {k for k in before.keys() | after.keys() if before.get(k) != after.get(k)}
    who = {n for n, _d in diff}
    shown = {(n, int(d)) for n, d in re.findall(r'(\S+ \S+) ให้เวร\S+(?: \(OT\))? (\d+) ม.ค.', said)}
    state['med1'] = after
    assert diff and who == {nm[N], nm['MED1-09']}, diff
    assert shown and shown <= diff, (said, diff)
    t.login(N)
    g = t.open('/shift-swaps')
    card = swap_card(g, nm[N], nm['MED1-09'])
    t.shot(card)
    assert 'แลกเวรสำเร็จ' in card.inner_text(), card.inner_text()
    return 'พยาบาลเห็นสถานะ แลกเวรสำเร็จ เวรที่เปลี่ยน: ' + ', '.join(f'{n} วันที่ {d}: {before.get((n, d), "ว่าง")}→{after.get((n, d), "ว่าง")}' for n, d in sorted(diff, key=lambda x: (x[1], x[0])))


@test(32, H)
def _(t):
    nm = names(t)
    g = t.open('/shift-swaps')
    card = swap_card(g, nm['MED1-08'], nm[N])
    btn(card, 'ปฏิเสธ').click()
    m = modal(g)
    m.locator('input, textarea').first.fill('ทดสอบปฏิเสธ')
    btn(m, 'ยืนยันปฏิเสธ').click()
    card.wait_for(state='detached')
    open_schedule(t, MED1)
    assert shifts_only(grid(g)) == state['med1']
    t.login(N)
    g = t.open('/shift-swaps')
    card = swap_card(g, nm['MED1-08'], nm[N])
    t.shot(card)
    assert 'ถูกปฏิเสธ' in card.inner_text() and 'ทดสอบปฏิเสธ' in card.inner_text(), card.inner_text()
    return 'สถานะถูกปฏิเสธ พร้อมเหตุผล เวรในตารางไม่เปลี่ยน'


# ---------- คำขอลา ----------
def ask_leave(g, start, end):
    btn(g, 'ยื่นคำขอลาใหม่').click()
    m = modal(g)
    opt = field(m, 'ประเภทการลา')
    opt.select_option(value='VACATION')
    field(m, 'วันที่เริ่มลา').fill(start)
    field(m, 'วันที่สิ้นสุด').fill(end)
    field(m, 'เหตุผล').fill('ทดสอบอัตโนมัติ')
    m.locator('button[type=submit]').click()
    return m


@test(33, 'UAT-LEAVE')
def _(t):
    g = t.open('/leaves')
    left = g.get_by_label('วันลาคงเหลือของฉัน').inner_text()
    assert re.search(r'ลาพักร้อนคงเหลือ\s+1 วัน', left), left
    msg = ask_leave(g, '2027-01-25', '2027-01-27').locator('.bg-red-50')
    msg.wait_for()
    t.shot()
    assert 'เหลือ 1 วัน' in msg.inner_text()
    return msg.inner_text()


@test(34, 'UAT-LEAVE')
def _(t):
    g = t.open('/leaves')
    ask_leave(g, '2027-01-25', '2027-01-25')
    g.get_by_text('คำขอลาของฉัน (1)').wait_for()
    t.shot()
    assert 'รอ' in g.locator('main').inner_text()
    return 'ยื่นได้ ขึ้นในคำขอลาของฉัน สถานะรอการอนุมัติ'


@test(35, N)
def _(t):
    g = t.open('/leaves')
    msg = ask_leave(g, '2027-01-28', '2027-01-26').locator('.bg-red-50')
    msg.wait_for()
    t.shot()
    return msg.inner_text()


def leave_card(g, name, day):
    return g.locator('main div.rounded-\\[10px\\]').filter(has_text=name).filter(has_text=f'{day} ม.ค.').first


def wait_replacement(t, card):
    btn(card, 'ใช้ผลนี้').wait_for(timeout=120000)
    return re.findall(r'(\S+ \S+) (เวร\S+): (.+?) ขึ้นแทน', card.inner_text())


@test(36, H)
def _(t):
    nm = names(t)
    g = t.open('/leaves')
    card = leave_card(g, nm['MED1-04'], 19)
    btn(card, 'อนุมัติ').click()
    state['added'] = wait_replacement(t, card)
    t.shot(card)
    assert len(state['added']) == 1, card.inner_text()
    return 'ได้คนแทน: ' + ' '.join(state['added'][0])


def apply_and_compare(t, code, day):
    nm = names(t)
    g = open_schedule(t, MED1)
    before = shifts_only(grid(g))
    t.open('/leaves')
    card = leave_card(g, nm[code], day)
    added = wait_replacement(t, card)
    btn(card, 'ใช้ผลนี้').click()
    g.get_by_text('ผู้ลายังมีเวรค้าง').wait_for(state='detached')
    open_schedule(t, MED1)
    after = shifts_only(grid(g))
    diff = {k for k in before.keys() | after.keys() if before.get(k) != after.get(k)}
    assert diff == {(nm[code], day), (added[0][2], day)}, diff
    return g, added


@test(37, H)
def _(t):
    g, added = apply_and_compare(t, 'MED1-04', 19)
    g.locator(f'tbody td button[aria-label^="{added[0][2]} วันที่ 19 "]').scroll_into_view_if_needed()
    t.shot()
    return f'วันที่ 19 เปลี่ยนแค่ 2 ช่อง: ผู้ลาออก {added[0][2]} เข้าแทน คนอื่นเหมือนเดิม'


@test(38, H)
def _(t):
    nm = names(t)
    g = t.open('/leaves')
    card = leave_card(g, nm['MED1-03'], 15)
    btn(card, 'อนุมัติ').click()
    btn(card, 'หาคนแทน').click()
    added = wait_replacement(t, card)
    t.shot(card)
    assert len(added) == 1, added
    apply_and_compare(t, 'MED1-03', 15)
    v = check_rules(g)
    t.shot()
    assert not v, v
    return 'ได้คนแทน: ' + ' '.join(added[0]) + ' และตรวจกฎผ่าน'


@test(39, 'MED1-03')
def _(t):
    g = t.open('/leaves')
    card = leave_card(g, names(t)['MED1-03'], 15)
    t.shot(card)
    left = g.get_by_label('วันลาคงเหลือของฉัน').inner_text().replace('\n', ' ')
    assert 'อนุมัติแล้ว' in card.inner_text(), card.inner_text()
    assert re.search(r'ลาพักร้อนคงเหลือ\s+9 วัน', left), left
    return card.inner_text().replace('\n', ' · ') + ' · ' + left


@test(40)
def _(t):
    name = state['added'][0][2]
    code = next(c for c, n in names(t).items() if n == name)
    if code == 'UAT-NEW':
        g = t.fresh()
        t.submit_login(code)
        g.wait_for_url('**/change-password*')
        field(g, 'รหัสผ่านปัจจุบัน').fill(args.password)
        field(g, 'รหัสผ่านใหม่').fill(args.password + '5')
        field(g, 'ยืนยันรหัสผ่านใหม่').fill(args.password + '5')
        g.click('button[type=submit]')
        g.wait_for_url(re.compile('dashboard|login'))
        if 'login' in g.url:
            t.submit_login(code, args.password + '5')
            g.wait_for_url('**/dashboard')
    else:
        g = t.login(code)
    t.open('/notifications')
    item = g.locator('main ul li').filter(has_text='คุณได้รับเวรเพิ่ม').first
    item.wait_for()
    t.shot(item)
    return f'{code}: ' + item.inner_text().replace('\n', ' · ')


# ---------- เวลาลงงาน ----------
def attendance_file(t):
    g = t.open('/attendance')
    g.get_by_label('เลือกไฟล์ลงเวลา').set_input_files(SAMPLES / 'attendance-uat.csv')
    r = g.get_by_text('ผลตรวจไฟล์')
    r.wait_for()
    g.wait_for_timeout(300)
    return g, r.inner_text()


@test(41, A)
def _(t):
    g, msg = attendance_file(t)
    t.shot()
    rows = [x.strip() for x in g.locator('.max-h-56 tbody tr td:first-child').all_inner_texts()]
    assert 'ใหม่ 5 ' in msg and 'มีอยู่แล้ว 1 ' in msg and 'ผิดพลาด 3 แถว' in msg and 'เวลาไม่ครบ 2 ' in msg and rows == ['8', '9', '10'], (msg, rows)
    return msg + ' แถวที่ผิด ' + ', '.join(rows)


@test(42, A)
def _(t):
    g, _m = attendance_file(t)
    g.get_by_role('button', name=re.compile(r'^บันทึก \d+ รายการ')).click()
    g.get_by_text('บันทึกแล้ว:').wait_for()
    t.shot()
    g, msg = attendance_file(t)
    t.shot()
    assert 'ใหม่ 0 ' in msg and 'มีอยู่แล้ว 6 ' in msg and 'ผิดพลาด 3 แถว' in msg, msg
    return 'นำเข้าซ้ำ: ' + msg


@test(43, A)
def _(t):
    g = t.open('/attendance')
    set_period(g, 'ธันวาคม', 2569)
    rows = g.locator('tbody tr').filter(has_text='UAT-TIME')
    rows.first.wait_for()
    n = rows.count()
    t.shot(rows.first)
    btn(rows.first, 'แก้เวลา').click()
    m = modal(g)
    ci, co = field(m, 'เข้างาน'), field(m, 'ออกงาน')
    a, b = ci.input_value(), co.input_value()
    day = (a or b)[:10]
    if not a:
        ci.fill(f'{day}T08:00')
    if not b or b == a:
        co.fill(f'{day}T16:00')
    field(m, 'เหตุผล').fill('ลืมลงเวลา ยืนยันกับหัวหน้าแล้ว')
    btn(m, 'บันทึก').click()
    expect(rows).to_have_count(n - 1)
    t.shot()
    return f'รายการของ UAT-TIME ที่ต้องแก้ เหลือ {n - 1} จาก {n}'


# ---------- OT ----------
def ot(t):
    g = t.open('/overtime')
    set_period(g, 'พฤศจิกายน', 2569)
    return g


@test(44, A)
def _(t):
    g = ot(t)
    g.get_by_role('button', name=re.compile('^คำนวณ')).click()
    msg = g.locator('main .bg-green-50').first
    msg.wait_for(timeout=60000)
    t.shot()
    assert '89 คน' in msg.inner_text() and '27 คน' in msg.inner_text(), msg.inner_text()
    return msg.inner_text()


@test(45, A)
def _(t):
    g = ot(t)
    line = g.get_by_text('อนุมัติแล้ว 0 จาก 89 คน')
    line.wait_for()
    t.shot()
    assert btn(g, 'ปิดรอบ').count() == 0
    return 'ปิดรอบไม่ได้ตามที่ควร แต่ต่างจากขั้นตอนที่เขียน: ระบบซ่อนปุ่มปิดรอบไว้จนกว่าจะอนุมัติครบ โดยแสดงว่าอนุมัติแล้ว 0 จาก 89 คน'


def approve_record(g, row, shot=None):
    btn(row, 'ตรวจ').click()
    d = g.locator('[aria-label="ตรวจ OT รายบุคคล"]')
    d.locator('table').first.wait_for()
    solved = 0
    while btn(d, 'ตัดสิน').count():
        btn(d, 'ตัดสิน').first.click()
        f = d.locator('form').first
        if not field(f, 'ให้ OT').input_value():
            field(f, 'ให้ OT').fill('0')
        field(f, 'เหตุผล').fill('ทดสอบ: ตรวจกับหัวหน้าเวรแล้ว')
        if shot and not solved:
            shot()
        left = btn(d, 'ตัดสิน').count()
        btn(f, 'บันทึกผลตัดสิน').click()
        expect(btn(d, 'ตัดสิน')).to_have_count(left - 1)
        solved += 1
    ok = btn(d, 'อนุมัติ')
    if ok.count():
        expect(ok).to_be_enabled()
        ok.click()
        ok.wait_for(state='detached')
    if d.count():
        g.keyboard.press('Escape')
        if d.count():
            d.get_by_role('button', name=re.compile('ปิด|✕')).first.click()
    d.wait_for(state='detached')
    return solved


@test(46, A)
def _(t):
    g = ot(t)
    row = g.locator('tbody tr').filter(has_text='ต้องตัดสิน').first
    code = re.search(r'[A-Z0-9]+-[A-Z0-9]+', row.inner_text())[0]
    row = g.locator('tbody tr').filter(has_text=code)
    n = approve_record(g, row, t.shot)
    expect(row).to_contain_text('อนุมัติแล้ว')
    t.shot(row)
    return f'{code}: ตัดสิน {n} รายการ แล้วอนุมัติได้'


@test(47, N)
def _(t):
    g = t.open('/my-overtime')
    set_period(g, 'พฤศจิกายน', 2569)
    g.get_by_text('ค่า OT (บาท)').wait_for()
    stat = g.locator('main div.gap-x-8').first.inner_text().replace('\n', ' ')
    t.shot()
    g.locator('main textarea').fill('ทดสอบ: อยู่ช่วยรับผู้ป่วยใหม่หลังเลิกเวร')
    btn(g, 'ส่งคำชี้แจง').click()
    ok = g.get_by_text('ส่งคำชี้แจงแล้ว')
    ok.wait_for()
    t.shot(ok)
    return stat + ' ส่งคำชี้แจงได้'


def adjustment(t, pay_month, orig_month):
    g = t.open('/overtime')
    set_period(g, pay_month, 2569)
    btn(g, 'เพิ่มรายการปรับปรุง').click()
    m = modal(g)
    sel = field(m, 'บุคลากร')
    sel.select_option(value=sel.locator('option').filter(has_text='MED1-05').first.get_attribute('value'))
    m.get_by_label('เดือน', exact=True).select_option(label=orig_month)
    field(m, 'ชั่วโมง').fill('1')
    field(m, 'บาท').fill('100')
    field(m, 'เหตุผล').fill('ทดสอบปรับปรุงยอด')
    btn(m, 'บันทึก').click()
    g.wait_for_timeout(1200)
    return g, m


@test(48, A)
def _(t):
    g, m = adjustment(t, 'พฤศจิกายน', 'ตุลาคม')
    if m.count() and m.locator('.bg-red-50').count():
        why = m.locator('.bg-red-50').inner_text()
        t.shot()
        # ต้องมีรอบเดิมที่ปิดแล้วก่อน จึงปิดรอบพฤศจิกายนในข้อ 49 แล้วลงรายการในรอบธันวาคม
        state['adjust_later'] = why
        raise LookupError(why)
    box = g.get_by_text('รายการปรับปรุงที่จ่ายในรอบนี้')
    box.wait_for()
    t.shot(box)
    return g.locator('main li').filter(has_text='ทดสอบปรับปรุงยอด').inner_text()


def claim_rows(t, g=None):
    """รายงาน OT เดือน พ.ย. ของอายุรกรรม 1: {ชื่อ: (จำนวนตัวอักษร, รวมเวร, อัตรา, รวมเงิน)}"""
    g = t.open('/reports/overtime-claim')
    set_period(g, 'พฤศจิกายน', 2569)
    g.get_by_label('หน่วยงาน').select_option(label=MED1)
    b = g.locator('main').get_by_text('ดาวน์โหลด PDF')
    b.wait_for()
    g.wait_for_timeout(1500)
    p = save(t, lambda: b.click(), 'ot-check.pdf')
    text = subprocess.run(['pdftotext', '-layout', str(p), '-'], capture_output=True, text=True).stdout
    out = {}
    for line in text.splitlines():
        m = re.match(r'\s*(\d+)\s+(.+?)\s{2,}(?:RN|PN|NA)\s+(\d+)(.*?)(\d+)\s+[\d,.]+\s+[\d,.]+\s+([\d,]+\.\d\d)', line)
        if m:
            out[int(m[1])] = (len(re.findall(r'[ชบด]', m[4])), int(m[5]), int(m[3]), float(m[6].replace(',', '')))
    return out


def red_cells(t):
    g = t.open('/schedules')
    g.locator('tr', has_text='พฤศจิกายน').filter(has_text=MED1).first.get_by_text('เปิดตาราง').click()
    btn(g, 'เดือน').click()
    g.locator('tbody td button').first.wait_for()
    spans = 'els => els.flatMap(b => [...b.querySelectorAll(":scope > span")].filter(s => getComputedStyle(s).color === "%s").map(() => b.getAttribute("aria-label")))' % OT_RED
    return g, g.locator('tbody td button').evaluate_all(spans)


@test(68, A)
def _(t):
    """ต้องทำก่อนปิดรอบ: รายงาน OT ต้องเท่ากับเวรที่ติ๊กในตารางทุกคน และติ๊กเพิ่มแล้วรายงานเพิ่มทันที"""
    rows = claim_rows(t)
    g, red = red_cells(t)
    t.shot()
    people = {}
    for label in red:
        people[label.split(' วันที่ ')[0]] = people.get(label.split(' วันที่ ')[0], 0) + 1
    assert rows and sorted(people.values()) == sorted(r[1] for r in rows.values()), (people, rows)
    assert all(marks == total and total * rate == money for marks, total, rate, money in rows.values()), rows
    before = sum(r[1] for r in rows.values())
    cell_ = g.locator('tbody td button[aria-label*="เวรบ่าย"]:not([aria-label*="OT"])').first
    cell_.click()
    box = g.locator('[aria-label="รายละเอียดเวร"]').get_by_label(re.compile('^นับ.*เป็น OT$')).first
    for expected in (before + 1, before):
        with g.expect_response(lambda r: r.url.endswith('/overtime')) as res:
            box.click()
        assert res.value.ok, res.value.text()
        t.shot()
        now = sum(r[1] for r in claim_rows(t).values())
        assert now == expected, (now, expected)
        if expected > before:
            g, _x = red_cells(t)
            cell_.click()
    return f'{len(people)} คน {before} เวร ตรงกันทุกคน จำนวนเวร × อัตรา = เงินทุกบรรทัด ติ๊กเพิ่ม 1 เวรได้ {before + 1} เอาออกกลับเป็น {before} โดยไม่ต้องกดคำนวณใหม่'


@test(49, A)
def _(t):
    import openpyxl
    g = ot(t)
    g.locator('tbody tr').first.wait_for()
    while True:
        todo = g.locator('tbody tr').filter(has_not_text='อนุมัติแล้ว')
        n = todo.count()
        if n == 0:
            break
        code = re.search(r'[A-Z0-9]+-[A-Z0-9]+', todo.first.inner_text())[0]
        row = g.locator('tbody tr').filter(has_text=code)
        approve_record(g, row)
        expect(row).to_contain_text('อนุมัติแล้ว')
    btn(g, 'ปิดรอบ').click()
    btn(modal(g), 'ยืนยันปิดรอบ').click()
    btn(g, 'ส่งออก Excel').wait_for()
    t.shot()
    x = save(t, lambda: btn(g, 'ส่งออก Excel').click(), 'payroll.xlsx')
    c = save(t, lambda: btn(g, 'ส่งออก CSV').click(), 'payroll.csv')
    ws = openpyxl.load_workbook(x).active
    rows = list(csv.reader(c.read_text('utf-8-sig').splitlines()))
    btn(g.locator('tbody tr').first, 'ดู').click()
    d = g.locator('[aria-label="ตรวจ OT รายบุคคล"]')
    d.locator('table').first.wait_for()
    t.shot()
    assert not btn(d, 'แก้ OT').count() and not btn(d, 'อนุมัติ').count()
    assert ws.max_row > 80 and len(rows) > 80, (ws.max_row, len(rows))
    return f'อนุมัติผ่านหน้าจอครบ 89 คน ปิดรอบแล้วไม่มีปุ่มแก้ไข Excel {ws.max_row} แถว CSV {len(rows)} แถว'


def adjust_after_close(t):
    g, m = adjustment(t, 'ธันวาคม', 'พฤศจิกายน')
    err = m.locator('.bg-red-50').inner_text() if m.count() and m.locator('.bg-red-50').count() else None
    assert not err, err
    if not g.get_by_text('รายการปรับปรุงที่จ่ายในรอบนี้').count():
        g.wait_for_timeout(1500)
    box = g.locator('main li').filter(has_text='ทดสอบปรับปรุงยอด')
    box.wait_for()
    t.shot(box)
    return f"ลงได้เมื่อรอบเดิมปิดแล้วเท่านั้น (ลองก่อนปิด ระบบตอบว่า \"{state['adjust_later']}\") จึงทดสอบหลังข้อ 49 ในรอบธันวาคม: {box.inner_text()}"


@test(50, A)
def _(t):
    g = t.open('/reports/overtime-claim')
    set_period(g, 'พฤศจิกายน', 2569)
    g.get_by_label('หน่วยงาน').select_option(label=MED1)
    g.wait_for_load_state('networkidle')
    b = g.locator('main').get_by_text('ดาวน์โหลด PDF')
    b.wait_for()
    g.wait_for_timeout(1500)
    t.shot()
    return pdf_ok(t, save(t, lambda: b.click(), 'ot-claim.pdf'), ['นอกเวลาราชการ', 'อายุรกรรม'])


# ---------- ความเหนื่อยล้า ----------
def fatigue(t):
    g = t.open('/fatigue')
    set_period(g, 'ธันวาคม', 2569)
    return g


@test(51, A)
def _(t):
    g = fatigue(t)
    btn(g, 'คำนวณความเหนื่อยล้า').click()
    msg = g.locator('main .bg-green-50').first
    msg.wait_for(timeout=60000)
    t.shot()
    body = g.locator('main').inner_text()
    assert '90 คน' in msg.inner_text() and 'เกินเกณฑ์ 7 คน' in msg.inner_text(), msg.inner_text()
    assert names(t)[N] not in body
    return msg.inner_text() + ' ไม่แสดงชื่อรายบุคคล'


@test(52, H)
def _(t):
    g = fatigue(t)
    nm = names(t)
    g.get_by_text('ทั้งทีม').wait_for()
    t.shot()
    body = g.locator('main').inner_text()
    others = [n for c, n in nm.items() if c.startswith(('MED2-', 'ICU-', 'SURG-', 'ER-')) and n in body]
    team = g.locator('main li.grid').filter(has_text=nm[N]).inner_text().split()
    card = re.search(r'คะแนนสูงสุดของเดือนคือ 73 .*', body)
    assert card, 'การ์ดเตือนไม่อธิบายว่าทำไมคะแนนไม่ตรงกับคะแนนสูงสุด'
    t.shot(g.get_by_text('ทั้งทีม'))
    assert team[-1] == '73' and not others, (others, team)
    return f'{nm[N]} คะแนนสูงสุดของเดือน 73 และไม่เห็นคนของหออื่น การ์ดเตือนอธิบายว่า "{card[0]}"'


@test(54, N)
def _(t):
    g = t.open('/my-fatigue')
    set_period(g, 'ธันวาคม', 2569)
    g.locator('main textarea').fill('ทดสอบ: วันที่ 10 ไม่ได้ขึ้นเวรจริง')
    t.shot()
    btn(g, 'ส่งคำขอทบทวน').click()
    g.get_by_text('รอหัวหน้าตอบ').wait_for()
    t.login(H)
    g = fatigue(t)
    req = g.get_by_text('ขอทบทวน:').first
    req.wait_for()
    t.shot(req)
    return 'หัวหน้าเห็น: ' + req.inner_text()


@test(53, H)
def _(t):
    g = fatigue(t)
    nm = names(t)
    card = g.locator('main div.rounded-\\[10px\\]').filter(has_text='MED1-02').filter(has=btn(g, 'ปรับแล้ว')).first
    btn(card, 'ปรับแล้ว').click()
    field(modal(g), 'ปรับหรือดูแลอย่างไร').fill('ลดเวรดึก 1 เวรและให้พัก 2 วัน')
    btn(modal(g), 'บันทึก').click()
    done = g.get_by_text('ลดเวรดึก 1 เวรและให้พัก 2 วัน')
    done.wait_for()
    t.shot(done)
    return f'{nm[N]}: ' + done.inner_text()


# ---------- รายงาน โปรไฟล์ มือถือ ----------
@test(55, A)
def _(t):
    g = t.open('/executive')
    set_period(g, 'พฤศจิกายน', 2569)
    g.locator('main tbody tr').first.wait_for()
    t.shot()
    body = g.locator('main').inner_text()
    miss = [w for w in ['ผู้ป่วยต่อพยาบาล', 'ค่า OT', 'ขาดงาน', 'ลาออก'] if w not in body]
    assert not miss, miss
    return 'มีครบ 4 ตัวชี้วัด แยกตามหอ ' + str(g.locator('main tbody tr').count()) + ' หอ'


@test(56, A)
def _(t):
    g = t.open('/reports/performance')
    set_period(g, 'พฤศจิกายน', 2569)
    g.get_by_label('หน่วยงาน').select_option(label=MED1)
    g.wait_for_load_state('networkidle')
    g.wait_for_timeout(2000)
    t.shot()
    empty = g.get_by_text('ยังไม่มีตารางเวรของเดือนนี้').count() or g.locator('main .bg-red-50').count()
    t.open('/reports')
    set_period(g, 'พฤศจิกายน', 2569)
    g.locator('main tbody tr').first.wait_for()
    t.shot()
    assert not empty
    return f"รายงานขึ้นเวรมีเอกสาร และตารางกำลังคนมี {g.locator('main tbody tr').count()} แถว"


@test(57, N)
def _(t):
    g = t.open('/dashboard')
    g.locator('header button').last.click()
    g.wait_for_timeout(300)
    link = g.locator('header a[href="/profile"]').last
    link.click()
    g.wait_for_url('**/profile')
    g.get_by_text('รหัส MED1-02').wait_for()
    t.shot()
    body = g.locator('main').inner_text()
    assert all(w in body for w in ['หน่วยงาน', MED1, 'ระดับ', 'โทรศัพท์', 'อีเมล']), body
    return 'เห็นหน่วยงาน ระดับ โทรศัพท์ อีเมลครบ'


@test(58)
def _(t):
    g = t.fresh(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    t.submit_login(N)
    g.wait_for_url('**/dashboard')
    wide = {}
    over = lambda: g.evaluate('document.documentElement.scrollWidth - innerWidth')
    t.open('/my-schedule')
    set_period(g, 'มกราคม', 2570)
    wide['เวรของฉัน'] = over()
    t.shot()
    t.open('/leaves')
    btn(g, 'ยื่นคำขอลาใหม่').click()
    field(modal(g), 'เหตุผล').fill('ทดสอบบนมือถือ')
    wide['ฟอร์มยื่นลา'] = over()
    t.shot()
    assert max(wide.values()) <= 0, wide
    return 'ทั้ง 2 หน้าไม่ล้นจอกว้าง 390 พิกเซล'


# ---------- เวร OT ----------
OT_RED = 'rgb(192, 0, 0)'


def cell(g, name, day):
    return g.locator(f'tbody td button[aria-label^="{name} วันที่ {day} "]')


def letter(g, name, day):
    return cell(g, name, day).locator('span').first.evaluate('e => [e.innerText.trim(), getComputedStyle(e).color]')


@test(59, A)
def _(t):
    g = open_schedule(t, MED2)
    c = shifts_only(grid(g))
    name = next(n for (n, d), s in c.items() if s == 'เวรบ่าย' and d == 5)
    before = letter(g, name, 5)
    cell(g, name, 5).click()
    g.get_by_label('แก้ไขเวรนี้').click()
    ed = g.locator('[aria-label="กำหนดเวร"]')
    ed.get_by_label('OT', exact=True).check()
    t.shot()
    btn(ed, 'บันทึก 1 วัน').click()
    ed.wait_for(state='detached')
    g.wait_for_load_state('networkidle')
    after = letter(g, name, 5)
    t.shot(cell(g, name, 5))
    g.reload()
    cell(g, name, 5).wait_for()
    saved = letter(g, name, 5)
    btn(g, 'ดูประวัติการแก้ไข').click()
    log = g.locator('main ul.space-y-2 > li').first
    log.wait_for()
    t.shot(log)
    assert before[1] != OT_RED and after == saved == ['บ', OT_RED], (before, after, saved)
    assert 'เวรบ่าย → เวรบ่าย (OT)' in log.inner_text(), log.inner_text()
    open_schedule(t, MED1)
    nm = names(t)['MED1-10']
    blue = {letter(g, n, d)[0] for (n, d) in shifts_only(grid(g)) if n == nm and letter(g, n, d)[1] == OT_RED}
    t.shot(cell(g, nm, 1))
    assert blue == {'ช', 'บ', 'ด'}, blue
    return f'ติ๊ก OT ให้ {name} วันที่ 5 แล้วตัวอักษร บ เป็นสีแดง ยังอยู่หลังโหลดใหม่ และอยู่ในประวัติ / อายุรกรรม 1 เห็น ช บ ด สีแดงครบ'


@test(60, A)
def _(t):
    g = ot(t)
    btn(g.locator('tbody tr').filter(has_text='MED1-10'), re.compile('ดู|ตรวจ')).click()
    d = g.locator('[aria-label="ตรวจ OT รายบุคคล"]')
    row = d.locator('tbody tr').filter(has_text='(OT)').first
    row.wait_for()
    t.shot(row)
    x = [c.strip() for c in row.locator('td').all_inner_texts()]
    assert float(x[4]) >= 8, x
    return ' · '.join(c.replace('\n', ' ') for c in x if c)


# ---------- ผู้ลงนามในรายงาน ----------
@test(61, A)
def _(t):
    g = t.open('/wards')
    btn(g.locator('tbody tr').filter(has_text=MED2), 'แก้ไข').click()
    m = modal(g)
    one = m.get_by_role('group', name='ผู้ลงนามที่ 1')
    one.get_by_label('ชื่อ-สกุล').fill('นางสาวทดสอบ ลงนาม')
    one.get_by_label('ตำแหน่งวิชาชีพ').fill('พยาบาลวิชาชีพชำนาญการ')
    one.get_by_label('ตำแหน่งที่ลงนาม').fill('หัวหน้าหอผู้ป่วยอายุรกรรม 2')
    t.shot(one)
    btn(m, 'บันทึก').click()
    m.wait_for(state='detached')
    said = {}
    for ward, words in ((MED1, ['หัวหน้าหอผู้ป่วยอายุรกรรม 1', 'หัวหน้ากลุ่มงานการพยาบาลผู้ป่วยอายุรกรรม', 'รักษาการในตำแหน่งหัวหน้าพยาบาล', 'เจ้าพนักงานการเงินและบัญชีปฏิบัติงาน']),
                        (MED2, ['นางสาวทดสอบ ลงนาม', 'หัวหน้าหอผู้ป่วยอายุรกรรม 2', 'รักษาการในตำแหน่งหัวหน้าพยาบาล', 'เจ้าพนักงานการเงินและบัญชีปฏิบัติงาน'])):
        g = open_schedule(t, ward)
        p = save(t, lambda: btn(g, 'ส่งออก PDF').click(), f'signers-{ward[-1]}.pdf')
        pdf_ok(t, p, ['ลงชื่อ'])
        text = subprocess.run(['pdftotext', '-layout', str(p), '-'], capture_output=True, text=True).stdout
        said[ward] = text.count('ลงชื่อ')
        plain = lambda s: re.sub(r'\s|[\u0e31-\u0e33\u0e34-\u0e3a\u0e47-\u0e4e\uf700-\uf71a]', '', s)  # สระและวรรณยุกต์ใน PDF สลับลำดับได้
        miss = [w for w in words if plain(w) not in plain(text)]
        assert not miss, (ward, miss, text[-900:])
    assert set(said.values()) == {4}, said
    return 'รายงานมีผู้ลงนาม 4 ช่อง ช่อง 1–2 เปลี่ยนตามหอ ช่อง 3–4 ใช้ค่าจากตั้งค่าโรงพยาบาล'


# ---------- หลายเวรในวันเดียว ----------
def strips(g, name, day):
    """[(ตัวอักษร, สี)] ของทุกเวรในช่องนั้น"""
    return [tuple(x) for x in cell(g, name, day).locator(':scope > span').evaluate_all('els => els.map(e => [e.innerText.trim(), getComputedStyle(e).color])')]


def add_shift(g, name, day, shift):
    cell(g, name, day).click()
    btn(g.locator('[aria-label="รายละเอียดเวร"]'), 'เพิ่มเวรในวันนี้').click()
    ed = g.locator('[aria-label="เพิ่มเวร"]')
    btn(ed, shift).click()
    assert ed.get_by_label('OT', exact=True).is_checked(), 'เวรที่เพิ่มต้องติ๊ก OT ให้ก่อน'
    return ed


@test(62, A)
def _(t):
    g = open_schedule(t, MED2)
    base = [v for v in check_rules(g) if 'ต่อเนื่อง' in v]
    c = shifts_only(grid(g))
    name, day = next((n, d) for (n, d), s in c.items() if s == 'เวรเช้า' and 2 < d < 28 and not any((n, x) in c for x in (d - 1, d + 1)))
    for shift in ('เวรบ่าย', 'เวรดึก'):
        ed = add_shift(g, name, day, shift)
        t.shot()
        btn(ed, 'บันทึก 1 วัน').click()
        ed.wait_for(state='detached')
        g.wait_for_load_state('networkidle')
    g.reload()
    cell(g, name, day).wait_for()
    got = strips(g, name, day)
    t.shot(cell(g, name, day))
    assert [x[0] for x in got] == ['ช', 'บ', 'ด'] and got[0][1] != OT_RED and got[1][1] == got[2][1] == OT_RED, got
    three = [v for v in check_rules(g) if 'ต่อเนื่อง' in v]
    assert three == base, three
    set_shift(g, name, day + 1, 'เวรเช้า')
    four = [v for v in check_rules(g) if f'{name} ขึ้นเวรต่อเนื่อง 4 เวร' in v]
    t.shot()
    assert len(four) == 1, four
    set_shift(g, name, day + 1, 'วันหยุด')
    cell(g, name, day).click()
    g.get_by_label('ลบเวรดึก').click()
    g.wait_for_load_state('networkidle')
    g.wait_for_timeout(500)
    left = strips(g, name, day)
    assert [x[0] for x in left] == ['ช', 'บ'], left
    return f'{name} วันที่ {day}: เพิ่มบ่ายและดึกเป็น OT ได้ (3 เวรต่อกันไม่ผิดกฎ) เพิ่มเวรเช้าวันถัดไปเป็นเวรที่ 4 แล้วขึ้น "{four[0]}" / ลบเฉพาะเวรดึกได้'


@test(63, A)
def _(t):
    import openpyxl
    g = open_schedule(t, MED1)
    nm = names(t)['MED1-10']
    g = open_schedule(t, MED1)
    days = {d for (n, d) in shifts_only(grid(g)) if n == nm}
    normal = {d for d in days if any(x[1] != OT_RED for x in strips(g, nm, d))}
    ot_only = days - normal
    double = [d for d in days if len(strips(g, nm, d)) > 1]
    text = lambda p: subprocess.run(['pdftotext', '-layout', str(p), '-'], capture_output=True, text=True).stdout
    p = save(t, lambda: btn(g, 'ส่งออก PDF').click(), 'work-report.pdf')
    work = text(p)
    pdf_ok(t, p, ['ลงชื่อ'])
    x = save(t, lambda: btn(g, 'ส่งออก Excel').click(), 'work-report.xlsx')
    ws = openpyxl.load_workbook(x).active
    row = next([c.value for c in r] for r in ws.iter_rows() if r[1].value == nm)
    filled = {i - 1 for i, v in enumerate(row) if 2 <= i < 33 and v and 'เวร' in str(v)}
    assert ot_only and double, (ot_only, double)
    assert filled == normal and not any('OT' in str(v) for v in row), (filled, normal)
    assert '*' not in work and 'OT' not in work and 'หมายถึง' not in work, work[-600:]
    g = t.open('/reports/overtime-claim')
    set_period(g, 'พฤศจิกายน', 2569)
    g.get_by_label('หน่วยงาน').select_option(label=MED1)
    b = g.locator('main').get_by_text('ดาวน์โหลด PDF')
    b.wait_for()
    g.wait_for_timeout(1500)
    q = save(t, lambda: b.click(), 'ot-report.pdf')
    pdf_ok(t, q, ['นอกเวลาราชการ', 'อายุรกรรม'])
    claim = text(q)
    marks = sum(len(re.findall(r'(?<!\S)[ชบด]+(?!\S)', x)) for x in claim.splitlines() if re.search(r'\d,?\d*\.\d\d', x))
    total = re.findall(r'(\d+) +[\d,]+\.\d\d +[\d,]+\.\d\d +[\d,]+\.\d\d', claim)[-1]
    assert marks > 0 and total == str(marks), (marks, total)
    assert '*' not in claim and 'OT' not in claim and 'หัก ณ' in claim and 'ช' in claim, claim[-900:]
    return f'รายงานปฏิบัติงานไม่มีเวร OT ของ {nm} (วันที่ {sorted(ot_only)} เป็นช่องหยุด) ไม่มี * และหมายเหตุ / รายงาน OT แสดง ช บ ด จำนวนเวร และภาษีหัก ณ ที่จ่าย'


# ---------- ติ๊ก OT หลังประกาศ และกฎดึกต่อเช้า ----------

@test(64, A)
def _(t):
    nm = names(t)['MED1-12']
    text = lambda p: subprocess.run(['pdftotext', '-layout', str(p), '-'], capture_output=True, text=True).stdout
    g = open_schedule(t, MED1)
    before_pdf = text(save(t, lambda: btn(g, 'ส่งออก PDF').click(), 'before-claim.pdf'))
    before_grid = grid(g)
    day = min(d for (n, d), s in shifts_only(before_grid).items() if n == nm)
    look = strips(g, nm, day)
    cell(g, nm, day).click()
    card = g.locator('[aria-label="รายละเอียดเวร"]')
    box = card.get_by_label(re.compile('^นับ.*เป็น OT$')).first
    with g.expect_response(lambda r: r.url.endswith('/overtime')) as res:
        box.click()
    assert res.value.ok, res.value.text()
    t.shot()
    assert box.is_checked()
    g.reload()
    cell(g, nm, day).wait_for()
    assert grid(g) == before_grid and strips(g, nm, day) == look, 'ตารางต้องไม่เปลี่ยน'
    after_pdf = text(save(t, lambda: btn(g, 'ส่งออก PDF').click(), 'after-claim.pdf'))
    assert after_pdf == before_pdf, 'รายงานปฏิบัติงานต้องไม่เปลี่ยน'
    btn(g, 'ดูประวัติการแก้ไข').click()
    log = g.locator('main ul.space-y-2 > li').first
    log.wait_for()
    assert 'ตารางไม่เปลี่ยน' in log.inner_text(), log.inner_text()
    return f'ติ๊ก OT ให้ {nm} วันที่ {day} หลังประกาศได้ ตารางและรายงานปฏิบัติงานเหมือนเดิมทุกตัวอักษร และมีในประวัติ'


@test(65, A)
def _(t):
    g = t.open('/scheduling-rules')
    row = g.locator('tbody tr').filter(has_text='ห้ามขึ้นเวรเช้าต่อจากเวรดึกทันที')
    row.wait_for()
    t.shot()
    assert row.get_by_role('button').count() == 0 and 'ปิดหรือลบไม่ได้' in row.inner_text()
    g = open_schedule(t, MED2)
    c = shifts_only(grid(g))
    name, day = next((n, d) for (n, d), s in c.items() if s == 'เวรบ่าย' and d < 30 and (n, d + 1) not in c)
    ed = add_shift(g, name, day, 'เวรดึก')
    btn(ed, 'บันทึก 1 วัน').click()
    ed.wait_for(state='detached')
    g.wait_for_load_state('networkidle')
    set_shift(g, name, day + 1, 'เวรเช้า')
    found = [v for v in check_rules(g) if name in v and 'พักไม่ครบ' in v]
    t.shot()
    assert len(found) == 1, found
    return f'บ่าย-ดึก-เช้า ของ {name}: {found[0]}'


# ---------- ลาพักร้อน (V) ----------
@test(66, N)
def _(t):
    """หลังข้อ 38 MED1-03 ได้รับอนุมัติลาพักร้อนวันที่ 15"""
    g = t.open('/department-schedule')
    btn(g, 'เดือน').click()
    btn(g, 'ถัดไป').click()
    g.get_by_text(JAN).wait_for()
    v = g.locator('tbody td button[aria-label*="ลาพักร้อน"]')
    v.first.wait_for()
    t.shot()
    label = v.first.get_attribute('aria-label')
    assert v.count() == 1 and 'วันที่ 15 ' in label and v.first.inner_text().strip().startswith('V'), (v.count(), label)
    assert g.get_by_text('(V)').count() == 1, 'ต้องมีคำอธิบาย V'
    return f'เพื่อนร่วมงานเห็น: {label}'


@test(67, A)
def _(t):
    import openpyxl
    g = open_schedule(t, MED1)
    nm = g.locator('tbody td button[aria-label*="ลาพักร้อน"]').first.get_attribute('aria-label').split(' วันที่ ')[0]
    x = save(t, lambda: btn(g, 'ส่งออก Excel').click(), 'vacation.xlsx')
    rows = [[c.value for c in r] for r in openpyxl.load_workbook(x).active.iter_rows()]
    head = next(r for r in rows if r[1] == 'ชื่อ-สกุล')
    row = dict(zip(head, next(r for r in rows if r[1] == nm)))
    assert row[15] == 'V' and row['ลาพักร้อน (V)'] == 1, row
    n = sum(str(row[d]).count('เวร') for d in range(1, 32) if row[d])
    assert row['รวมเวร'] == n and row['รวมชั่วโมง'] == n * 8, (n, row)
    for r in rows[rows.index(head) + 1:]:
        q = dict(zip(head, r))
        used = sum(1 for d in range(1, 32) if q[d])
        assert q['วันหยุด'] + used <= 31, q
    p = save(t, lambda: btn(g, 'ส่งออก PDF').click(), 'vacation.pdf')
    pdf_ok(t, p, ['ลงชื่อ'])
    g.get_by_role('tab', name='รายบุคคล').click()
    table = g.locator('main table').last.locator('tbody tr').filter(has_text=nm)
    cells = table.locator('td').all_inner_texts()
    t.shot(table)
    assert cells[4] == '1', cells
    return f'{nm}: V 1 วัน ไม่นับเป็นเวร รวม {n} เวร {n * 8} ชม. ตรงกันทั้งหน้าจอและ Excel'


@test(69, A)
def _(t):
    """เจ้าหน้าที่ประจำแผนก: เพิ่มได้ ลงเวรได้ แต่ไม่นับเป็นพยาบาลขั้นต่ำ"""
    g = t.open('/users')
    btn(g, '+ เพิ่มผู้ใช้').click()
    m = modal(g)
    field(m, 'รหัสประจำตัว').fill('MED2-S1')
    field(m, 'ชื่อ-สกุล').fill('สมศรี ประจำแผนก')
    field(m, 'เบอร์โทรศัพท์').fill('081-234-5678')
    field(m, 'รหัสผ่านเริ่มต้น').fill(args.password)
    field(m, 'ตำแหน่ง').select_option(label='เจ้าหน้าที่ประจำแผนก')
    field(m, 'หอผู้ป่วย').select_option(label=MED2)
    t.shot()
    btn(m, 'บันทึก').click()
    row = g.locator('tbody tr').filter(has_text='MED2-S1')
    row.wait_for()
    assert 'จนท.' in row.inner_text(), row.inner_text()
    g = open_schedule(t, MED2)
    c = shifts_only(grid(g))
    day = min(range(1, 32), key=lambda d: sum(1 for (n, x), s in c.items() if x == d and s == 'เวรเช้า'))
    for (n, x), s in list(c.items()):
        if x == day and s == 'เวรเช้า':
            set_shift(g, n, day, 'วันหยุด')
    low = [v for v in check_rules(g) if 'เวรเช้า' in v and f'วันที่ {day} ' in v]
    set_shift(g, 'สมศรี ประจำแผนก', day, 'เวรเช้า')
    still = [v for v in check_rules(g) if 'เวรเช้า' in v and f'วันที่ {day} ' in v]
    t.shot()
    assert low and still, (low, still)
    p = save(t, lambda: btn(g, 'ส่งออก PDF').click(), 'staff.pdf')
    pdf_ok(t, p, ['ลงชื่อ'])
    return f'ลงเวรเช้าวันที่ {day} ให้เจ้าหน้าที่แล้ว ยังเตือนว่าพยาบาลไม่พอ: {still[0]}'


@test(70, A)
def _(t):
    """อัตรา OT กรอกเป็นบาทต่อเวร และรายงานใช้อัตรานั้น"""
    g = t.open('/overtime')
    btn(g, 'หลักเกณฑ์และอัตรา').click()
    m = modal(g)
    want = {'RN': '850', 'PN': '390', 'NA': '330', 'จนท.': '400'}
    got = {k: field(m, f'{k} (บาท/เวร)').input_value() for k in want}
    t.shot()
    assert got == want, got
    field(m, 'NA (บาท/เวร)').fill('333')
    btn(m, 'บันทึก').click()
    m.wait_for(state='detached')
    btn(g, 'หลักเกณฑ์และอัตรา').click()
    odd = field(modal(g), 'NA (บาท/เวร)').input_value()
    assert odd == '333', odd
    field(modal(g), 'NA (บาท/เวร)').fill('330')
    btn(modal(g), 'บันทึก').click()
    modal(g).wait_for(state='detached')
    return f'อัตราต่อเวร {got} และกรอกเลขคี่ เช่น 333 ได้ไม่ปัดเพี้ยน'


@test(71, N)
def _(t):
    """พยาบาลเปิดหน้าจัดตารางเวรไม่ได้ ถูกพาไปตารางของหน่วยงานแทน"""
    g = t.open('/dashboard')
    g.get_by_role('button', name='จัดตารางเวร').click()
    g.get_by_role('link', name='ตารางเวรหน่วยงาน').wait_for()
    links = [a.get_attribute('href') for a in g.locator('nav a').all()]
    assert '/schedules' not in links, links
    seen = []
    g.on('response', lambda r: seen.append((r.status, r.url)) if '/api/' in r.url else None)
    for path in ('/schedules', '/schedules/00000000-0000-0000-0000-000000000000'):
        g = t.open(path)
        g.wait_for_url('**/department-schedule')
    t.shot()
    denied = [u for c, u in seen if c == 403]
    assert not denied, denied
    status = g.evaluate("""async () => {
        const token = localStorage.getItem('accessToken');
        return (await fetch('/api/v1/schedules', { headers: { Authorization: `Bearer ${token}` } })).status;
    }""")
    assert status == 403, status
    return 'ไม่มีเมนูจัดเวร ลิงก์เดิมพาไปตารางหน่วยงาน และ API ไม่ให้พยาบาลอ่านฉบับร่าง'


@test(72, A)
def _(t):
    """ล้างตารางทั้งเดือน: ถามยืนยันก่อน เดือนอื่นและวันลาไม่หาย ตารางที่อนุมัติหรือประกาศแล้วล้างไม่ได้"""
    g = t.open('/schedules')
    rows = g.locator('tbody tr')
    rows.first.wait_for()
    all_rows = rows.all_inner_texts()
    locked = next(r for r in all_rows if 'ประกาศใช้แล้ว' in r)
    target = next(r for r in all_rows if 'ร่าง' in r or 'รอตรวจทาน' in r)
    api = """async ([method, path]) => {
        const token = localStorage.getItem('accessToken');
        const r = await fetch('/api/v1' + path, { method, headers: { Authorization: `Bearer ${token}` } });
        return [r.status, await r.json()];
    }"""

    def open_row(text):
        g = t.open('/schedules')
        g.locator('tbody tr').nth(all_rows.index(text)).get_by_role('link').click()
        g.wait_for_url('**/schedules/*')
        btn(g, 'ตรวจกฎการจัดเวร').wait_for()
        g.locator('tbody td button').first.wait_for()
        return g.url.rsplit('/', 1)[1]

    locked_id = open_row(locked)
    assert btn(g, 'ล้างข้อมูล').count() == 0
    before_locked = len(g.evaluate(api, ['GET', f'/schedules/{locked_id}'])[1]['assignments'])
    code, body = g.evaluate(api, ['DELETE', f'/schedules/{locked_id}/assignments'])
    assert code == 409 and 'ประกาศใช้แล้ว' in body['message'], (code, body)

    sid = open_row(target)
    count = len(g.evaluate(api, ['GET', f'/schedules/{sid}'])[1]['assignments'])
    assert count > 0
    leaves = len(g.evaluate(api, ['GET', '/leaves?status=APPROVED'])[1])
    btn(g, 'ล้างข้อมูล').click()
    m = modal(g)
    expect(m).to_contain_text(f'{count} เวร')
    t.shot()
    btn(m, 'ยกเลิก').click()
    assert len(g.evaluate(api, ['GET', f'/schedules/{sid}'])[1]['assignments']) == count
    btn(g, 'ล้างข้อมูล').click()
    btn(modal(g), f'ล้าง {count} เวร').click()
    modal(g).wait_for(state='detached')
    expect(btn(g, 'ล้างข้อมูล')).to_be_disabled()
    btn(g, 'ดูประวัติการแก้ไข').click()
    g.get_by_text(f'ล้างตารางเวรทั้งเดือน {count} เวร').wait_for()
    t.shot()
    assert g.evaluate(api, ['GET', f'/schedules/{sid}'])[1]['assignments'] == []
    assert len(g.evaluate(api, ['GET', f'/schedules/{locked_id}'])[1]['assignments']) == before_locked
    assert len(g.evaluate(api, ['GET', '/leaves?status=APPROVED'])[1]) == leaves
    return f'ล้าง {count} เวรหลังยืนยัน ตารางที่ประกาศแล้วล้างไม่ได้ ({before_locked} เวรอยู่ครบ) วันลาอยู่ครบ {leaves} ใบ'


@test(73, A)
def _(t):
    """กฎจำนวนขั้นต่ำต้องเลือกเวรก่อนบันทึก ทั้งบนหน้าจอและ API"""
    g = t.open('/scheduling-rules')
    rows = g.locator('tbody tr')
    rows.first.wait_for()
    g.wait_for_timeout(500)
    before = rows.count()
    btn(g, '+ เพิ่มกฎ').click()
    btn(modal(g), 'บันทึก').click()
    g.wait_for_timeout(500)
    assert modal(g).is_visible() and rows.count() == before
    t.shot()
    code, body = g.evaluate("""async () => {
        const token = localStorage.getItem('accessToken');
        const r = await fetch('/api/v1/scheduling-rules', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ruleType: 'HARD', ruleKey: 'MIN_STAFF_PER_SHIFT', parameters: { shiftCode: '', min: 5 } }) });
        return [r.status, await r.json()];
    }""")
    assert code == 400 and 'เลือกประเภทเวร' in body['message'], (code, body)
    btn(modal(g), 'ยกเลิก').click()
    return 'ไม่เลือกเวรแล้วบันทึกไม่ได้ และ API ตอบให้เลือกประเภทเวร'


@test(74, S)
def _(t):
    """จำนวนขั้นต่ำกรอกเป็นคนหรือ % ก็ได้ แก้ช่องหนึ่งอีกช่องคิดใหม่"""
    g = t.open('/scheduling-rules')
    rows = g.locator('tbody tr')
    rows.first.wait_for()
    g.wait_for_timeout(500)
    before = rows.count()
    btn(g, '+ เพิ่มกฎ').click()
    m = modal(g)
    field(m, 'ใช้กับหอผู้ป่วย').select_option(label=MED1)
    field(m, 'ประเภทเวร').select_option(index=1)
    people, pct = field(m, 'จำนวนขั้นต่ำ'), field(m, 'คิดเป็น')
    total = int(re.search(r'คิดจากพยาบาล (\d+) คน', m.inner_text()).group(1))
    assert total > 5, total
    people.fill('5')
    assert float(pct.input_value()) == round(500 / total, 1), pct.input_value()
    pct.fill('20')
    want = -(-20 * total // 100)
    assert int(people.input_value()) == want, (people.input_value(), want)
    pct.fill('')
    assert people.input_value() == ''
    pct.fill('50')
    field(m, 'ใช้กับหอผู้ป่วย').select_option(label=SURG)
    surg = int(re.search(r'คิดจากพยาบาล (\d+) คน', m.inner_text()).group(1))
    assert int(people.input_value()) == -(-50 * surg // 100), people.input_value()
    pct.fill('20')
    want = -(-20 * surg // 100)
    t.shot()
    btn(m, 'บันทึก').click()
    expect(rows).to_have_count(before + 1)
    row = rows.filter(has_text=SURG)
    expect(row).to_contain_text(f'"min":{want}')
    btn(row, 'แก้ไข').click()
    assert field(modal(g), 'จำนวนขั้นต่ำ').input_value() == str(want)
    field(modal(g), 'จำนวนขั้นต่ำ').fill('3')
    btn(modal(g), 'บันทึก').click()
    expect(row).to_contain_text('"min":3')
    t.shot(row)
    g.once('dialog', lambda d: d.accept())
    btn(row, 'ลบ').click()
    expect(rows).to_have_count(before)
    return f'หอ {total} คน: 5 คน = {round(500 / total, 1)}% / หอ {surg} คน: 20% = {want} คน แก้ได้ทั้งสองช่อง'


@test(75, A)
def _(t):
    """วันหยุดแสดง O ทั้งมุมมองเดือนและสัปดาห์"""
    g = open_schedule(t, MED1)
    off = g.locator('tbody td button[aria-label$=" วันหยุด"]')
    texts = off.all_inner_texts()
    assert texts and set(x.strip() for x in texts) == {'O'}, set(texts)
    t.shot()
    btn(g, 'สัปดาห์').click()
    g.wait_for_timeout(500)
    week = {x.strip() for x in off.all_inner_texts()}
    assert week == {'O วันหยุด'}, week
    t.shot()
    return f'วันหยุดในเดือน {len(texts)} ช่องแสดง O ทุกช่อง'


@test(76, S)
def _(t):
    """เกณฑ์ชั่วโมงทำงาน 5 ข้อ: เพิ่มแบบเตือนแล้วยังอนุมัติได้ ตั้งเป็นบังคับแล้วอนุมัติไม่ได้"""
    g = t.open('/scheduling-rules')
    rows = g.locator('tbody tr')
    rows.first.wait_for()
    btn(g, 'เพิ่มเกณฑ์นี้ 5 ข้อ').click()
    warn = rows.filter(has_text='เตือน')
    expect(warn).to_have_count(5)
    expect(btn(g, re.compile('^เพิ่มเกณฑ์นี้'))).to_have_count(0)
    t.shot()
    text = ' / '.join(warn.all_inner_texts())
    assert all(x in text for x in ('ไม่เกิน 12 ชม.', 'ไม่เกิน 52 ชม.', 'ไม่เกิน 48 ชม.', 'อย่างน้อย 11 ชม.', 'ไม่เกิน 3 วัน')), text

    g = open_schedule(t, MED1)
    before = check_rules(g)
    box = g.get_by_label('ข้อเตือน', exact=True)
    box.wait_for()
    lines = box.locator('summary').all_inner_texts()
    assert any('เวลาพักระหว่างเวร' in x for x in lines), lines
    box.locator('summary').filter(has_text='เวลาพักระหว่างเวร').click()
    first = box.locator('details[open] li').first.inner_text()
    assert 'ต่ำกว่าเกณฑ์ 11 ชม.' in first and 'NIGHT' not in first and 'AFTERNOON' not in first, first
    t.shot(box)

    t.open('/scheduling-rules')
    rest = rows.filter(has_text='เวลาพักระหว่างเวร')
    btn(rest, 'แก้ไข').click()
    m = modal(g)
    assert field(m, 'อย่างน้อย').input_value() == '11'
    field(m, 'เมื่อเกินเกณฑ์').select_option(label='บังคับ อนุมัติไม่ได้')
    t.shot()
    btn(m, 'บันทึก').click()
    m.wait_for(state='detached')
    expect(rest).to_contain_text('บังคับ')
    open_schedule(t, MED1)
    after = check_rules(g)
    assert len(after) > len(before) and any('ต่ำกว่าเกณฑ์ 11 ชม.' in x for x in after), after[:3]
    t.open('/scheduling-rules')
    for name in ('ชั่วโมงทำงานรวมต่อวัน', 'ชั่วโมงทำงานรวมต่อสัปดาห์', 'ชั่วโมงเวรปกติต่อสัปดาห์', 'เวลาพักระหว่างเวร', 'วันที่ทำงาน 12 ชม. ติดกัน'):
        row = rows.filter(has_text=name)
        g.once('dialog', lambda d: d.accept())
        btn(row, 'ลบ').click()
        expect(row).to_have_count(0)
    return 'เตือน: ' + ' / '.join(lines) + f' | ตั้งบังคับ: ข้อขัดแย้งเพิ่มจาก {len(before)} เป็น {len(after)}'


@test(77, A)
def _(t):
    """เลือกตารางเวร 8 หรือ 12 ชั่วโมง ค่าเริ่มต้น 8 และ AI จัดตามที่เลือก"""
    g = t.open('/schedules')
    rows = g.locator('tbody tr')
    rows.first.wait_for()
    rows.filter(has_text='ร่าง').first.get_by_role('link').click()
    g.wait_for_url('**/schedules/*')
    eight, twelve = g.get_by_label('ตารางเวร 8 ชั่วโมง'), g.get_by_label('ตารางเวร 12 ชั่วโมง')
    eight.wait_for()
    assert eight.is_checked() and not twelve.is_checked()
    expect(eight).to_be_disabled()
    legend = g.locator('main li').filter(has_text='เวรเช้า 12 ชม.')
    expect(legend).to_have_count(0)
    twelve.check()
    expect(legend).to_have_count(1)
    t.shot()

    def run():
        btn(g, 'ให้ AI จัดเวรให้').click()
        btn(g, 'ใช้ผลเสนอนี้').click(timeout=180000)
        g.get_by_text('ผลเสนอของ AI').wait_for(state='detached')
        g.locator('tbody td button').first.wait_for()
        g.wait_for_load_state('networkidle')
        g.wait_for_timeout(1500)
        return {x.strip() for x in g.locator('tbody td button[aria-label]').all_inner_texts()}

    eight.uncheck()
    expect(twelve).to_be_disabled()
    letters = run()
    assert {'ช12', 'ด12'} <= letters and not letters & {'ช', 'บ', 'ด'}, letters
    short = [x for x in check_rules(g) if 'ต่ำกว่าเกณฑ์ขั้นต่ำ' in x]
    assert not short, short[:3]
    t.shot()
    g.reload()
    twelve.wait_for()
    assert twelve.is_checked() and not eight.is_checked()
    eight.check()
    twelve.uncheck()
    back = run()
    assert back & {'ช', 'บ', 'ด'} and not back & {'ช12', 'ด12'}, back
    t.shot()
    return f'12 ชม.: {sorted(letters)} ไม่มีเวรที่คนขาด / กลับไป 8 ชม.: {sorted(back)}'


@test(78, A)
def _(t):
    """ลบตารางเวรที่ยังไม่อนุมัติ: ถามยืนยัน ลบได้ทั้งจากรายการและหน้าตาราง ที่อนุมัติหรือประกาศแล้วลบไม่ได้"""
    api = """async ([method, path]) => {
        const token = localStorage.getItem('accessToken');
        const r = await fetch('/api/v1' + path, { method, headers: { Authorization: `Bearer ${token}` } });
        return [r.status, await r.json()];
    }"""
    g = t.open('/schedules')
    rows = g.locator('tbody tr')
    rows.first.wait_for()
    everything = g.evaluate(api, ['GET', '/schedules'])[1]
    for i in range(rows.count()):
        text = rows.nth(i).inner_text()
        assert ('ลบตารางเวร' in text) == ('ร่าง' in text or 'รอตรวจทาน' in text), text
    locked = [s for s in everything if s['status'] in ('APPROVED', 'PUBLISHED')]
    assert {s['status'] for s in locked} == {'APPROVED', 'PUBLISHED'}, [s['status'] for s in everything]
    for s in locked:
        code, body = g.evaluate(api, ['DELETE', f"/schedules/{s['id']}"])
        assert code == 409, (s['status'], code, body)
    leaves = len(g.evaluate(api, ['GET', '/leaves?status=APPROVED'])[1])
    target = next(s for s in everything if s['status'] in ('DRAFT', 'REVIEW') and s['_count']['assignments'] > 0)
    row = rows.nth([s['id'] for s in everything].index(target['id']))
    btn(row, 'ลบตารางเวร').click()
    expect(modal(g)).to_contain_text(f"{target['_count']['assignments']} เวร")
    t.shot()
    btn(modal(g), 'ยกเลิก').click()
    assert g.evaluate(api, ['GET', f"/schedules/{target['id']}"])[0] == 200
    btn(row, 'ลบตารางเวร').click()
    btn(modal(g), 'ยืนยันลบ').click()
    expect(rows).to_have_count(len(everything) - 1)
    t.shot()
    assert g.evaluate(api, ['GET', f"/schedules/{target['id']}"])[0] == 404
    left = g.evaluate(api, ['GET', '/schedules'])[1]
    assert {s['id']: s['_count'] for s in left} == {s['id']: s['_count'] for s in everything if s['id'] != target['id']}
    assert len(g.evaluate(api, ['GET', '/leaves?status=APPROVED'])[1]) == leaves

    # สร้างเดือนเดิมใหม่ได้ แล้วลบจากหน้าตาราง
    create_schedule(g, target['ward']['name'])
    g.wait_for_url('**/schedules/*')
    g.get_by_role('button', name='ลบตารางเวร').click()
    btn(modal(g), 'ยืนยันลบ').click()
    g.wait_for_url('**/schedules')
    expect(rows).to_have_count(len(everything) - 1)
    return f"ลบ {target['ward']['name']} {target['_count']['assignments']} เวร ตารางอื่น {len(left)} ตารางครบ อนุมัติ/ประกาศแล้วลบไม่ได้ {len(locked)} ตาราง"


@test(79, A)
def _(t):
    """หน้าตารางเวร: รายการขัดแย้ง 3 คอลัมน์ไม่เกิน 10 บรรทัด แท็บรายบุคคล และหน้าต่างรอระหว่าง AI จัดเวร"""
    g = t.open('/schedules')
    rows = g.locator('tbody tr')
    rows.first.wait_for()
    create_schedule(g, 'ศัลยกรรม')  # ถูกลบไปในข้อ 78 จึงเป็นตารางว่าง ทุกวันผิดกฎจำนวนขั้นต่ำ
    g.wait_for_url('**/schedules/*')
    btn(g, 'ตรวจกฎการจัดเวร').wait_for()
    found = check_rules(g)
    assert len(found) >= 31, len(found)
    size = """() => { const u = document.querySelector('[aria-label="รายการขัดแย้ง"]'); const s = getComputedStyle(u);
        return [s.gridTemplateColumns.split(' ').length, u.clientHeight / parseFloat(s.lineHeight), document.documentElement.scrollWidth - innerWidth]; }"""
    seen = {}
    for width in (1920, 1440, 900, 390):
        g.set_viewport_size({'width': width, 'height': 945})
        g.wait_for_timeout(300)
        cols, lines, overflow = g.evaluate(size)
        seen[width] = cols
        assert lines <= 10.05 and overflow <= 0, (width, cols, lines, overflow)
        if width in (1920, 390):
            t.shot()
    assert seen == {1920: 3, 1440: 3, 900: 2, 390: 1}, seen
    g.set_viewport_size({'width': 1440, 'height': 900})

    tabs = g.get_by_role('tab')
    assert tabs.all_inner_texts() == ['ตารางเวร', 'รายบุคคล']
    expect(g.get_by_role('columnheader', name='ชั่วโมงรวม')).to_have_count(0)
    tabs.nth(1).click()
    g.get_by_role('columnheader', name='ชั่วโมงรวม').wait_for()
    expect(g.locator('tbody td button[aria-label]')).to_have_count(0)
    t.shot()

    btn(g, 'ให้ AI จัดเวรให้').click()
    wait = g.get_by_role('dialog', name='AI กำลังจัดเวร')
    wait.wait_for()
    assert wait.locator('svg.animate-spin').count() == 1
    g.wait_for_timeout(1500)
    if wait.count():
        t.shot()
    btn(g, 'ใช้ผลเสนอนี้').wait_for(timeout=180000)
    expect(wait).to_have_count(0)
    btn(g, 'ใช้ผลเสนอนี้').click()
    g.get_by_text('ผลเสนอของ AI').wait_for(state='detached')
    g.locator('tbody td button').first.wait_for()
    expect(btn(g, 'ส่งตรวจทาน')).to_be_disabled()
    fits = g.evaluate("() => document.documentElement.scrollHeight - innerHeight")
    g.wait_for_timeout(1000)
    t.shot()
    tabs.nth(1).click()
    g.locator('tbody tr').first.wait_for()
    t.shot()
    return f'{len(found)} ข้อขัดแย้ง คอลัมน์ตามความกว้างจอ {seen} ส่วนเกินจอหลังจัดเวร {fits}px'


def make_photo(path, color, size=(1200, 800)):
    from PIL import Image, ImageDraw
    im = Image.new('RGB', size, 'white')
    d = ImageDraw.Draw(im)
    w, h = size
    d.rectangle([w / 2 - h / 2, 0, w / 2 + h / 2, h], fill=color)
    d.ellipse([w / 2 - 150, 150, w / 2 + 150, 450], fill='#F2C9A1')
    im.save(path)
    return path


@test(80, A)
def _(t):
    """เบอร์โทรศัพท์บังคับกรอก และรูปโปรไฟล์วงกลมแสดงในตารางเวร"""
    g = t.open('/users')
    row = g.locator('tbody tr').filter(has_text='MED1-02')
    row.wait_for()
    btn(row, 'แก้ไข').click()
    m = modal(g)
    phone = field(m, 'เบอร์โทรศัพท์')
    for bad in ('', '12345', '0812345'):
        phone.fill(bad)
        btn(m, 'บันทึก').click()
        g.wait_for_timeout(200)
        assert m.is_visible() and not phone.evaluate('e => e.checkValidity()'), bad
    nurse = next(u for u in g.evaluate("""async () => (await (await fetch('/api/v1/users', { headers: { Authorization: `Bearer ${localStorage.getItem('accessToken')}` } })).json())""") if u['employeeCode'] == 'MED1-02')
    call = """async ([method, path, body]) => {
        const r = await fetch('/api/v1' + path, { method, headers: { Authorization: `Bearer ${localStorage.getItem('accessToken')}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
        return [r.status, await r.json()]; }"""
    code, body = g.evaluate(call, ['PATCH', f"/users/{nurse['id']}", {'fullName': nurse['fullName']}])
    assert code == 400 and 'เบอร์โทรศัพท์' in str(body['message']), (code, body)
    code, body = g.evaluate(call, ['PUT', f"/users/{nurse['id']}/photo", {'dataUrl': 'data:image/svg+xml;base64,PHN2Zz4='}])
    assert code == 400, (code, body)

    phone.fill('081-234-5678')
    fake = OUT / 'not-a-photo.png'
    fake.write_text('hello')
    m.get_by_label('เลือกรูปโปรไฟล์').set_input_files(fake)
    m.get_by_role('alert').wait_for()
    m.get_by_label('เลือกรูปโปรไฟล์').set_input_files(make_photo(OUT / 'face.png', '#2E86C1'))
    m.locator('img').wait_for()
    t.shot()
    btn(m, 'บันทึก').click()
    m.wait_for(state='detached')

    g = open_schedule(t, MED1)
    face = g.locator('tbody tr').filter(has_text='MED1-02').locator('th img')
    face.wait_for()
    shape = face.evaluate('e => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return [b.width, b.height, parseFloat(s.borderTopLeftRadius) >= b.width / 2 || s.borderTopLeftRadius.includes("%"), e.naturalWidth, e.src.length]; }')
    assert shape[0] == shape[1] and shape[2] and shape[3] == 160 and shape[4] < 80000, shape
    assert g.locator('tbody th img').count() == 1
    t.shot(face)

    # เจ้าของรูปเห็นในตารางหน่วยงาน เปลี่ยนรูปเองได้ แต่แก้ของคนอื่นไม่ได้
    t.login(N)
    g = t.open('/profile')
    g.locator('main img').first.wait_for()
    g.get_by_label('เลือกรูปโปรไฟล์').set_input_files(make_photo(OUT / 'face2.jpg', '#C0392B', (600, 900)))
    g.get_by_label(re.compile('^เมนูผู้ใช้')).locator('img').wait_for()
    g.wait_for_timeout(500)
    t.shot()
    g = t.open('/department-schedule')
    g.wait_for_load_state('networkidle')
    code, body = g.evaluate(call, ['GET', '/users/photos?wardId=00000000-0000-0000-0000-000000000000', None])
    assert code == 200 and list(body) == [nurse['id']], (code, list(body))
    code, _b = g.evaluate(call, ['PUT', f"/users/{nurse['id']}/photo", {'dataUrl': 'x'}])
    assert code == 403, code
    t.login(H)
    g = t.open('/profile')
    code, body = g.evaluate(call, ['GET', '/users/photos', None])
    assert nurse['id'] in body
    t.login(N)
    g = t.open('/profile')
    btn(g, 'ลบรูป').click()
    btn(g, 'เพิ่มรูปโปรไฟล์').wait_for()
    code, body = g.evaluate(call, ['GET', '/users/me/photo', None])
    assert body == {'dataUrl': None}, body
    return f'ไม่กรอกเบอร์บันทึกไม่ได้ รูปย่อเหลือ 160x160 ({round(shape[4] * 0.75 / 1000, 1)} KB) เป็นวงกลมในตารางเวร พยาบาลเปลี่ยนและลบรูปตัวเองได้'


@test(81, A)
def _(t):
    """ผู้ดูแลตั้งรหัสผ่านใหม่ให้บัญชีที่ถูกล็อก"""
    code, temp = 'MED2-03', args.password + 'New1'
    t.fresh()
    for _i in range(5):
        t.submit_login(code, 'WrongPass99')
    t.submit_login(code)
    assert 'ล็อก' in t.page.locator('form p.text-risk-critical').inner_text()

    def reset(must_change):
        t.login(A)
        g = t.open('/users')
        row = g.locator('tbody tr').filter(has_text=code)
        btn(row, 'ตั้งรหัสผ่าน').click()
        m = modal(g)
        field(m, 'รหัสผ่านใหม่').fill(temp)
        field(m, 'ยืนยันรหัสผ่านใหม่').fill('ไม่ตรง12345')
        btn(m, 'ตั้งรหัสผ่าน').click()
        m.get_by_text('รหัสผ่านทั้งสองช่องไม่ตรงกัน').wait_for()
        field(m, 'ยืนยันรหัสผ่านใหม่').fill(temp)
        m.get_by_role('checkbox').set_checked(must_change)
        t.shot()
        btn(m, 'ตั้งรหัสผ่าน').click()
        g.get_by_text(f'ตั้งรหัสผ่านใหม่ให้ {code}').wait_for()
        t.shot()

    reset(False)
    t.fresh()
    t.submit_login(code)
    assert '/login' in t.page.url, 'รหัสเดิมยังใช้ได้'
    t.submit_login(code, temp)
    t.page.wait_for_url('**/dashboard')
    reset(True)
    t.fresh()
    t.submit_login(code, temp)
    t.page.wait_for_url('**/change-password*')
    # สิทธิ์: ผู้ดูแลโรงพยาบาลแตะผู้ดูแลสูงสุดไม่ได้ และหัวหน้าหอใช้ไม่ได้
    call = """async ([method, path, body]) => {
        const r = await fetch('/api/v1' + path, { method, headers: { Authorization: `Bearer ${localStorage.getItem('accessToken')}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
        return [r.status, await r.json()];
    }"""
    t.login(A)
    g = t.open('/users')
    top = g.locator('tbody tr').filter(has_text=S)
    top.wait_for()
    assert btn(top, 'ตั้งรหัสผ่าน').count() == 0
    _c, users = g.evaluate(call, ['GET', '/users', None])
    ids = {u['employeeCode']: u['id'] for u in users}
    body = {'password': temp, 'mustChange': False}
    assert g.evaluate(call, ['POST', f'/users/{ids[S]}/reset-password', body])[0] == 403
    assert g.evaluate(call, ['PATCH', f'/users/{ids[S]}', {'password': temp}])[0] == 400
    assert g.evaluate(call, ['POST', f'/users/{ids[code]}/reset-password', {**body, 'password': 'abcdefgh'}])[0] == 400
    t.login(H)
    g = t.open('/users')
    g.locator('tbody tr').first.wait_for()
    assert btn(g, 'ตั้งรหัสผ่าน').count() == 0
    assert g.evaluate(call, ['POST', f'/users/{ids[N]}/reset-password', body])[0] == 403
    return 'ปลดล็อกและตั้งรหัสใหม่ได้ รหัสเดิมใช้ไม่ได้ เลือกบังคับเปลี่ยนรหัสได้ และสิทธิ์ถูกต้อง'


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=args.chrome, args=['--no-sandbox'])
        sessions, retry48 = {}, False
        for no in TESTS:
            fn, user = TESTS[no]
            t = Run(no, b, sessions)
            t0 = time.time()
            try:
                if user:
                    t.login(user)
                ok, note = True, fn(t)
            except LookupError as e:
                if no != 48:
                    raise
                retry48, ok, note = t, False, str(e)
            except Exception as e:  # noqa: BLE001 บันทึกข้อที่ไม่ผ่านแล้วทดสอบข้อต่อไป
                ok, note = False, (str(e).split('Call log')[0].strip()[:600] or repr(e))
                (OUT / f'error-{no:02d}.txt').write_text(traceback.format_exc())
                try:
                    if t.page and not t.shots:
                        t.shot()
                except Exception:  # noqa: BLE001
                    pass
                if user:  # เริ่มหน้าใหม่ ไม่ให้หน้าต่างที่ค้างกระทบข้อถัดไป
                    sessions.pop(user, None)
            results.append({'no': no, 'ok': ok, 'note': note, 'shots': t.shots, 'seconds': round(time.time() - t0, 1)})
            print(no, 'PASS' if ok else 'FAIL', note, flush=True)
            if no == 49 and retry48:
                r = next(x for x in results if x['no'] == 48)
                try:
                    retry48.login(A)
                    r['note'], r['ok'] = adjust_after_close(retry48), True
                except Exception as e:  # noqa: BLE001
                    r['note'] += ' / หลังปิดรอบ: ' + str(e)[:300]
                r['shots'] = retry48.shots
                print(48, 'RETRY', r['ok'], r['note'], flush=True)
        version = b.version
        b.close()
    results.sort(key=lambda r: r['no'])
    (OUT / 'results.json').write_text(json.dumps({'base': args.base, 'browser': version, 'finished': time.strftime('%Y-%m-%d %H:%M'), 'results': results}, ensure_ascii=False, indent=1))
    bad = [r['no'] for r in results if not r['ok']]
    print(f'ผ่าน {len(results) - len(bad)} ไม่ผ่าน {len(bad)} {bad}')
    sys.exit(1 if bad else 0)


main()
