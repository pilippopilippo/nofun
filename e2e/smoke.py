#!/usr/bin/env python3
"""End-to-end smoke test of the built app (dist/), served like GitHub Pages under /nofun/.

Every user-facing feature gets a quick check, so a change of layout can't silently break one:
setup, plan, ride controls, timer, FTP tests, workout list and upload, editor, report, settings,
profile and backup. No trainer is needed: the app runs without devices.

    npm run build:pages && python e2e/smoke.py
"""
import functools, http.server, json, os, shutil, sys, tempfile, threading, traceback
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / 'dist'
TODAY = 'new Date(2026, 10, 14, 10, 0, 0).valueOf()'  # Saturday of week 3 of a plan started 26 October
# the clock starts on that Saturday and keeps running (a frozen clock made every lap 0 s long,
# and Auuki drops laps of 0 s)
FIXED_DATE = f"""const __fixed = {TODAY}; const __start = performance.now(); const __Real = Date;
const __now = () => __fixed + (performance.now() - __start);
globalThis.Date = class extends __Real {{ constructor(...a) {{ if (a.length === 0) super(__now()); else super(...a); }} static now() {{ return __now(); }} }};"""
# Browsers under test have no usable Web Bluetooth (no adapter, or no API at all): nofun would
# show its "browser not supported" banner, which a real user never sees in Chrome. The same stub
# in every browser keeps the layout of a supported one.
BLUETOOTH_STUB = """try { Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: {
    getAvailability: async () => true,
    requestDevice: async () => { throw new DOMException('No devices in tests', 'NotFoundError'); },
    getDevices: async () => [],
    addEventListener() {}, removeEventListener() {},
} }); } catch (e) { /* keep the browser's own */ }"""
ZWO = """<workout_file><author>e2e</author><name>E2E upload</name><sportType>bike</sportType><workout>
<SteadyState Duration="300" Power="0.6"/></workout></workout_file>"""

# two intervals of 4 s: the whole workout runs in the test
SHORT_ZWO = """<workout_file><author>e2e</author><name>E2E short</name><sportType>bike</sportType><workout>
<SteadyState Duration="4" Power="0.5"/><SteadyState Duration="4" Power="0.7"/></workout></workout_file>"""

# a warm-up ramp of two 10 s steps (0-10, 10-20 s), then 10 s intervals (20-30, 30-40 s): each
# check below lands 3 s or more away from a boundary
OVERRIDE_ZWO = """<workout_file><author>e2e</author><name>E2E override</name><sportType>bike</sportType><workout>
<Warmup Duration="20" PowerLow="0.4" PowerHigh="0.5"/><SteadyState Duration="10" Power="0.6"/><SteadyState Duration="10" Power="0.7"/><SteadyState Duration="30" Power="0.55"/></workout></workout_file>"""

# a ride to leave unfinished: a reload in the middle must not lose it
KEEP_ZWO = """<workout_file><author>e2e</author><name>E2E keep</name><sportType>bike</sportType><workout>
<SteadyState Duration="10" Power="0.5"/><SteadyState Duration="20" Power="0.8"/><SteadyState Duration="600" Power="0.6"/></workout></workout_file>"""

results = []

# Known bugs, reported but not failing the run until they are fixed (see README, CI section).
KNOWN = set()

def check(name):
    def wrap(fn):
        @functools.wraps(fn)
        def run(*args):
            try:
                fn(*args)
                results.append((name, None))
                print(f'ok   {name}')
            except Exception as e:  # noqa: BLE001 - report every failure, keep going
                results.append((name, e))
                print(f'FAIL {name}: {e}')
                traceback.print_exc(limit=1)
        return run
    return wrap

def serve():
    tmp = Path(tempfile.mkdtemp())
    shutil.copytree(DIST, tmp / 'nofun')
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(tmp))
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    handler = functools.partial(Quiet, directory=str(tmp))
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f'http://127.0.0.1:{server.server_port}/nofun/'

def text(page, selector):
    return page.locator(selector).first.inner_text().strip()

def bottom_bar(page):
    return page.evaluate("document.querySelector('.menu')?.parentElement?.textContent.replace(/\\s+/g, ' ').trim()")

def click(page, selector):
    # scroll to the middle first: the fixed bottom bar covers the bottom edge of the page
    page.locator(selector).first.evaluate("e => e.scrollIntoView({block: 'center'})")
    page.wait_for_timeout(200)
    # force: Auuki's <page-group> is display: inline around block pages, and Playwright's
    # hit check reports it as covering the control; the browser itself hits the control
    page.click(selector, force=True)

TABS = {'Plan': 'plan', 'Ride': 'home', 'Workouts': 'workouts', 'Library': 'workouts', 'Settings': 'settings', 'You': 'settings'}

def go(page, label):
    if label in ('Library', 'Workouts'):  # a tab of Ride
        page.evaluate("document.querySelector('nofun-ride-tabs [data-tab=\"library\"]').click()")
    else:
        page.click(f'#{TABS[label]}-tab-btn', force=True)
    page.wait_for_timeout(300)
    active = page.evaluate("document.querySelector('.page.active')?.getAttribute('page')")
    assert active == TABS[label], f'{label}: active page is {active}'

def tab(page, name):
    page.evaluate(f"document.querySelector('.page.active nofun-ride-tabs [data-tab=\"{name}\"]').click()")
    page.wait_for_timeout(300)

def launch(p):
    """E2E_CHANNEL=chrome uses the Chrome already installed on the machine (GitHub's runners
    have it): nothing to download. Without it, or if that Chrome can't start, Playwright's own
    Chromium is used (python -m playwright install chromium)."""
    channel = os.environ.get('E2E_CHANNEL')
    if channel:
        try:
            browser = p.chromium.launch(channel=channel)
            print(f'browser: {channel} {browser.version}')
            return browser
        except Exception as e:  # noqa: BLE001
            print(f'browser: {channel} not usable ({str(e).splitlines()[0]}), using Playwright Chromium')
    browser = p.chromium.launch()
    print(f'browser: Playwright Chromium {browser.version}')
    return browser

def main():
    if not (DIST / 'index.html').exists():
        sys.exit('dist/ is missing: run npm run build:pages first')
    server, url = serve()
    errors = []
    with sync_playwright() as p:
        browser = launch(p)
        context = browser.new_context(viewport={'width': 1280, 'height': 900}, accept_downloads=True)
        context.add_init_script(FIXED_DATE)
        context.add_init_script(BLUETOOTH_STUB)
        page = context.new_page()
        page.set_default_timeout(8000)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('dialog', lambda d: d.accept())  # Auuki asks "Confirm Stop?"
        page.goto(url, wait_until='load')
        page.wait_for_timeout(1500)

        @check('opens on the setup, menu Plan · Ride · Library · You')
        def _():
            assert page.evaluate("document.querySelector('.page.active')?.getAttribute('page')") == 'plan'
            labels = page.evaluate("[...document.querySelectorAll('.menu--btn')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.textContent.trim())")
            assert labels == ['Plan', 'Ride', 'Library', 'You'], labels
            assert text(page, 'nofun-plan .nf-h1') == 'About you'
        _()

        @check('setup: you, plan, start date')
        def _():
            page.fill('[name="nf-name"]', 'E2E')
            page.fill('[name="nf-weight"]', '72')
            page.fill('[name="nf-ftp"]', '250')
            page.click('nofun-plan [data-action="next"]')
            page.click('nofun-plan [data-action="next"]')
            page.click('nofun-plan [data-action="start"]')
            page.wait_for_timeout(300)
            state = page.evaluate("JSON.parse(localStorage.getItem('nofun:plan-state'))")
            assert state['planId'] == 'new-granfondo' and state['start'] == '2026-11-09', state
            assert page.evaluate("localStorage.getItem('weight')") == '72'
            history = page.evaluate("JSON.parse(localStorage.getItem('nofun:ftp-history'))")
            assert history and history[0]['ftp'] == 250 and history[0]['source'] == 'setup', history
        _()

        @check('plan: week 3, today, done and missed, the Ride button loads the ride')
        def _():
            page.evaluate("localStorage.setItem('nofun:plan-state', JSON.stringify({planId: 'new-granfondo', start: '2026-10-26', done: {'3:new-granfondo-w3-wed': '2026-11-11'}}))")
            page.reload(wait_until='load')
            page.wait_for_timeout(1500)
            assert 'Week 3 of 11' in text(page, 'nofun-plan .nf-head'), text(page, 'nofun-plan .nf-head')
            assert text(page, '.nf-today .nf-today-title') == '90 min EM + 2×[4×2 min] SEPI'
            sides = page.evaluate("[...document.querySelectorAll('.nf-day .nf-day-side')].map(e => e.textContent.trim())")
            assert any(x.startswith('Done') for x in sides) and 'Ride' in sides, sides
            assert any(x.endswith('Again') for x in sides), f'no Again on a done ride: {sides}'
            assert 'W3 Sat' in bottom_bar(page), bottom_bar(page)  # today's ride is preselected
            page.click('.nf-today .nf-ride')
            page.wait_for_timeout(500)
            assert page.evaluate("document.querySelector('.page.active')?.getAttribute('page')") == 'home'
        _()

        @check('ride ready: workout, devices, Start, Ride screen')
        def _():
            flow = page.locator('nofun-ride-flow')
            assert flow.is_visible(), 'the ready screen is not shown'
            assert 'W3 Sat' in text(page, 'nofun-ride-flow .nf-flow-title'), text(page, 'nofun-ride-flow .nf-flow-title')
            assert page.locator('nofun-ride-flow .nf-device').count() == 3
            assert page.locator('nofun-ride-flow [data-action="start"]').count() == 1
            click(page, 'nofun-ride-flow [data-action="preview"]')
            assert not flow.is_visible(), 'Ride screen did not show the riding layout'
        _()

        @check('ride: the hero shows the target, the zone and what comes next')
        def _():
            target = text(page, 'nofun-ride-hero [data-v="target"]')
            control = page.input_value('#power-control-btn input')
            assert target == (f'{control} W' if int(control or 0) > 0 else '–'), (target, control)
            assert page.locator('nofun-ride-hero [data-v="next-line"]').is_visible()
            assert ' W' in text(page, 'nofun-ride-hero [data-v="next"]'), text(page, 'nofun-ride-hero [data-v="next"]')
        _()

        @check('ride: the whole screen, no scrollbar, at every size')
        def _():
          try:
            for width, height in [(1920, 969), (1366, 657), (1280, 900), (1077, 1760), (1024, 600), (790, 1420), (700, 900), (390, 844), (844, 390)]:
                page.set_viewport_size({'width': width, 'height': height})
                page.wait_for_timeout(250)
                problem = page.evaluate("""(() => {
                    const doc = document.scrollingElement;
                    if (doc.scrollHeight > innerHeight + 1) return `page scrolls: ${doc.scrollHeight} > ${innerHeight}`;
                    for (const e of document.querySelectorAll('.wrapper, #home-page, #home-page-wrapper'))
                        if (e.scrollHeight > e.clientHeight + 1) return `${e.id || e.className} scrolls`;
                    const fb = document.querySelector('.fixed-bottom').getBoundingClientRect();
                    const bar = fb.top > 0 ? fb.top : innerHeight;  // Auuki's phone-on-its-side layout: bar on the right
                    for (const sel of ['nofun-ride-hero', '#targets', '#graph-workout', '.data-tiles']) {
                        if (!document.querySelector(sel)) continue;
                        const e = document.querySelector(sel);
                        if (getComputedStyle(e).display === 'none') continue;  // dropped on very low screens
                        const r = e.getBoundingClientRect();
                        if (r.bottom > bar + 1 || r.height < 20) return `${sel} not fully visible (${Math.round(r.top)}-${Math.round(r.bottom)}, bar at ${Math.round(bar)})`;
                    }
                    for (const card of document.querySelectorAll('.nf-hero-card'))
                        if (card.scrollHeight > card.clientHeight + 1) return `a hero card is cut: ${card.textContent.trim().slice(0, 30)}`;
                    return '';
                })()""")
                assert not problem, f'{width}x{height}: {problem}'
                side = width >= 500 and height <= 432
                if not side:
                    bar = page.evaluate("document.querySelector('.fixed-bottom').getBoundingClientRect().height")
                    # one row on every window from 640 px (maximized or not), two rows on phones
                    assert abs(bar - (56 if width >= 640 or height <= 480 else 96)) <= 1, f'{width}x{height}: bottom bar {bar}px'
          finally:
            page.set_viewport_size({'width': 1280, 'height': 900})
            page.wait_for_timeout(250)
        _()

        @check('ride: 3-digit numbers and a cadence target fit their cards, on phones too')
        def _():
          send = lambda event, value: page.evaluate(f"window.dispatchEvent(new CustomEvent('{event}', {{detail: {{data: {value}}}}}))")
          try:
            for event, value in [('power3s', 385), ('cadence', 105), ('heartRate', 188), ('ui:cadence-target-set', 95)]:
                send(event, value)
            page.evaluate("""(() => { const h = document.querySelector('nofun-ride-hero');
                h.v.lap.textContent = '385'; h.v['lap-np'].textContent = '391'; h.v['lap-cadence'].textContent = '105'; })()""")
            for width, height in [(1280, 800), (390, 844), (360, 740), (375, 667), (360, 560)]:
                page.set_viewport_size({'width': width, 'height': height})
                page.wait_for_timeout(250)
                problem = page.evaluate("""(() => {
                    for (const card of document.querySelectorAll('nofun-ride-hero .nf-hero-card')) {
                        const name = card.querySelector('.nf-hero-label')?.textContent.trim();
                        if (card.scrollHeight > card.clientHeight + 1) return `${name}: card cut (${card.scrollHeight} > ${card.clientHeight})`;
                        for (const e of card.querySelectorAll('.nf-hero-mid, .nf-lap-value')) {
                            const r = document.createRange(); r.selectNodeContents(e);
                            const bottoms = [...r.getClientRects()].filter(x => x.width > 0).map(x => x.bottom);
                            if (Math.max(...bottoms) - Math.min(...bottoms) > 8) return `${name}: "${e.textContent.trim()}" breaks from its unit`;
                            if (e.scrollWidth > e.clientWidth + 1) return `${name}: "${e.textContent.trim()}" wider than its column`;
                        }
                    }
                    for (const e of document.querySelectorAll('nofun-ride-hero .nf-progress'))
                        if (e.getBoundingClientRect().height < 3) return 'the interval progress bar is squeezed away';
                    const foot = document.querySelector('.nf-hero-foot').getBoundingClientRect().bottom;
                    if (foot > document.querySelector('nofun-ride-hero').getBoundingClientRect().bottom + 1) return 'the line under the cards is cut';
                    return '';
                })()""")
                assert not problem, f'{width}x{height}: {problem}'
          finally:
            for event in ['power3s', 'cadence', 'heartRate', 'ui:cadence-target-set']:
                send(event, 0)
            page.set_viewport_size({'width': 1280, 'height': 900})
            page.wait_for_timeout(250)
        _()

        @check('ride: the workout graph fits its box after the window changes size')
        def _():
          try:
            for width, height in [(1077, 1760), (1916, 919), (790, 1420), (1280, 800)]:
                page.set_viewport_size({'width': width, 'height': height})
                page.wait_for_timeout(400)
                sizes = page.evaluate("""(() => { const g = document.querySelector('workout-graph');
                    return [Math.round(g.getBoundingClientRect().height), Math.max(0, ...[...g.querySelectorAll('.graph--bar')].map(b => Math.round(b.getBoundingClientRect().height)))]; })()""")
                assert sizes[1] > 0 and sizes[1] <= sizes[0] + 1, f'{width}x{height}: bars {sizes[1]}px in a graph of {sizes[0]}px'
          finally:
            page.set_viewport_size({'width': 1280, 'height': 900})
            page.wait_for_timeout(250)
        _()

        @check('ride: trainer modes switch with one tap')
        def _():
            for mode in ['resistance', 'slope', 'erg']:
                page.click(f'#{mode}-mode-btn')
                page.wait_for_timeout(150)
                assert 'active' in page.get_attribute(f'#{mode}-mode-controls', 'class'), mode
        _()

        @check('ride: ERG target -/+')
        def _():
            before = page.input_value('#power-control-btn input')
            page.click('#power-target-inc')
            page.wait_for_timeout(150)
            after = page.input_value('#power-control-btn input')
            assert after != before, (before, after)
            page.click('#power-target-dec')
        _()

        @check('ride: timer start, pause, lap, stop')
        def _():
            page.click('#watch-start')
            page.wait_for_timeout(2300)
            elapsed = text(page, '#elapsed-time')
            assert elapsed not in ('', '--:--:--'), elapsed
            assert text(page, 'nofun-ride-hero [data-v="left"]') != '–:––', 'interval time left not shown'
            off = page.evaluate("""(() => {
                const bar = document.querySelector('.fixed-bottom').getBoundingClientRect();
                const mid = (r) => (r.top + r.bottom) / 2;
                return [...document.querySelectorAll('.watch .control--btn')].filter(e => getComputedStyle(e).display !== 'none')
                    .map(e => Math.abs(mid(e.querySelector('svg').getBoundingClientRect()) - mid(bar))); })()""")
            assert off and max(off) <= 2, f'timer icons off centre by {off} px'
            left = lambda: text(page, 'nofun-ride-hero [data-v="left"]')
            first = left()
            click(page, 'nofun-ride-hero [data-action="skip"]')
            page.wait_for_timeout(1200)
            skipped = left()
            assert skipped != first and skipped.startswith(('1:5', '2:0')), f'Skip: {first} -> {skipped}'
            click(page, 'nofun-ride-hero [data-action="back"]')
            page.wait_for_timeout(1200)
            assert left().startswith(('9:5', '10:0')), f'Previous: {left()}'
            page.click('#watch-pause')
            page.wait_for_timeout(1200)
            paused = text(page, '#elapsed-time')
            page.wait_for_timeout(1200)
            assert text(page, '#elapsed-time') == paused, 'timer runs while paused'
            page.click('#watch-stop')
            page.wait_for_timeout(300)
            assert page.locator('.nf-stop-dialog').is_visible(), 'no in-app confirmation for Stop'
            click(page, '.nf-stop-dialog [data-action="end"]')
            page.wait_for_timeout(600)
        _()

        @check('ride done: summary, FIT download, new ride')
        def _():
            assert page.locator('nofun-ride-flow .nf-flow-done').is_visible(), 'no summary after Stop'
            values = page.evaluate("[...document.querySelectorAll('nofun-ride-flow .nf-stat-value')].map(e => e.textContent)")
            assert values[0] not in ('0:00', ''), values
            with page.expect_download() as download:
                click(page, 'nofun-ride-flow [data-action="download"]')
            assert download.value.suggested_filename.endswith('.fit'), download.value.suggested_filename
            click(page, 'nofun-ride-flow [data-action="new"]')
            assert page.locator('nofun-ride-flow .nf-device').count() == 3
        _()

        @check('workouts: both FTP tests first, select, upload a .zwo')
        def _():
            go(page, 'Workouts')
            names = page.evaluate("[...document.querySelectorAll('.workout--name')].map(e => e.textContent.trim())")
            assert names[:2] == ['Ramp test', '20-minute test'], names[:3]
            assert 'Ramp Test' not in names
            click(page, 'workout-item:has(.workout--name:text-is("20-minute test")) .workout--name')
            page.wait_for_timeout(300)
            assert '20-minute test' in bottom_bar(page), bottom_bar(page)
            zwo = Path(tempfile.mkdtemp()) / 'e2e.zwo'
            zwo.write_text(ZWO)
            page.set_input_files('#workouts-page input[type="file"], input[type="file"]', str(zwo))
            page.wait_for_timeout(600)
            assert page.locator('.workout--name:text-is("E2E upload")').count() == 1
        _()

        @check('library: search, filters, Create workout')
        def _():
            go(page, 'Library')
            visible = lambda: page.evaluate("[...document.querySelectorAll('workout-item')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.querySelector('.workout--name').textContent.trim())")
            click(page, 'nofun-library-tools [data-filter="tests"]')
            assert visible() == ['Ramp test', '20-minute test'], visible()
            click(page, 'nofun-library-tools [data-filter="yours"]')
            assert visible() == ['E2E upload'], visible()
            click(page, 'nofun-library-tools [data-filter="all"]')
            page.fill('nofun-library-tools input[name="nf-search"]', 'chili')
            assert visible() and all('Chili' in n for n in visible()), visible()
            page.fill('nofun-library-tools input[name="nf-search"]', '')
            click(page, 'nofun-library-tools [data-action="create"]')
            page.wait_for_timeout(400)
            assert 'active' in (page.get_attribute('#view--workouts-editor', 'class') or ''), 'Create workout did not open Create'
            tab(page, 'library')
        _()

        @check('library: every card shows its graph, Ride opens the workout')
        def _():
            go(page, 'Library')
            hidden = page.evaluate("[...document.querySelectorAll('#view--workouts-workouts workout-item')].filter(e => getComputedStyle(e).display !== 'none' && getComputedStyle(e.querySelector('.workout--full-info')).display === 'none').length")
            assert hidden == 0, f'{hidden} cards without their graph'
            click(page, 'workout-item:has(.workout--name:text-is("Ramp test")) .nf-card-ride')
            assert page.evaluate("document.querySelector('.page.active')?.getAttribute('page')") == 'home'
            assert 'Ramp test' in bottom_bar(page), bottom_bar(page)
            go(page, 'Library')
        _()

        @check('while riding, nofun stays nofun (no account UI, no Planned list)')
        def _():
            go(page, 'Ride')
            state = page.evaluate("(() => { const f = document.querySelector('nofun-ride-flow'); return [f.hidden, f.view, f.status]; })()")
            assert state[1] == 'ready' and not state[0], f'ride flow: {state}'
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"start\"]').click()")
            page.wait_for_timeout(800)
            assert page.evaluate("document.documentElement.classList.contains('no-hosted-api')")
            go(page, 'Library')
            assert not page.locator('.nf-planned').is_visible(), 'the Planned list came back'
            go(page, 'You')
            click(page, '#link--settings-profile')
            assert not page.locator('auth-forms').is_visible() and not page.locator('#profile').is_visible(), 'account UI came back'
            page.click('#watch-pause', force=True)
            page.click('#watch-stop', force=True)
            page.wait_for_timeout(200)
            page.evaluate("document.querySelector('.nf-stop-dialog [data-action=\"end\"]').click()")
            page.wait_for_timeout(500)
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"new\"]')?.click()")
            go(page, 'Library')
        _()

        @check('library tabs: Workouts, Create (save lands in Yours), Rides')
        def _():
            go(page, 'Library')
            tabs = page.evaluate("[...document.querySelectorAll('.page.active nofun-ride-tabs .nf-tab')].map(e => e.textContent.trim())")
            assert tabs == ['Workouts', 'Create', 'Rides'], tabs
            tab(page, 'editor')
            assert page.locator('#view--workouts-editor').is_visible()
            ed = '#view--workouts-editor'
            labels = page.evaluate(f"[...document.querySelectorAll('{ed} .nf-cr-actions .nf-btn')].map(e => e.textContent.trim())")
            assert labels == ['+ Add interval', 'Start over', 'Download .zwo', 'Save to Workouts'], labels
            page.fill(f'{ed} [name="name"]', 'E2E created')
            # power typed in watts (the FTP is set): the % of FTP shows under it
            assert page.get_attribute(f'{ed} [data-unit="w"]', 'aria-pressed') == 'true'
            page.fill(f'{ed} [data-row="0"] [name="duration"]', '4')
            page.fill(f'{ed} [data-row="0"] [name="power"]', '200')
            hint = page.inner_text(f'{ed} [data-row="0"] [data-hint="power"]')
            assert hint.endswith('% FTP'), hint
            click(page, f'{ed} [data-action="add"]')
            page.fill(f'{ed} [data-row="1"] [name="power"]', 'lots')
            click(page, f'{ed} [data-action="save"]')
            message = page.inner_text(f'{ed} [data-v="message"]')
            assert message.startswith('Interval 2:'), f'a wrong power was saved: {message}'
            page.fill(f'{ed} [data-row="1"] [name="power"]', '150')
            # a range of power: both ends, the power inside it
            page.fill(f'{ed} [data-row="1"] [name="rangeLow"]', '120')
            click(page, f'{ed} [data-action="save"]')
            message = page.inner_text(f'{ed} [data-v="message"]')
            assert message == 'Interval 2: a range has two powers, from and to.', f'half a range was saved: {message}'
            page.fill(f'{ed} [data-row="1"] [name="rangeHigh"]', '180')
            hint = page.inner_text(f'{ed} [data-row="1"] [data-hint="range"]')
            assert hint == '48–72% FTP', hint
            click(page, f'{ed} [data-action="save"]')
            page.wait_for_timeout(800)
            assert 'active' in (page.get_attribute('#view--workouts-workouts', 'class') or ''), 'Save did not go back to Workouts'
            assert page.get_attribute('nofun-library-tools [data-filter="yours"]', 'aria-pressed') == 'true'
            shown = page.evaluate("[...document.querySelectorAll('workout-item')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.querySelector('.workout--name').textContent.trim())")
            assert 'E2E created' in shown, shown
            # edit it: Edit on its card opens it in Create; Save changes puts it in its place
            card = 'workout-item:has(.workout--name:text-is("E2E created"))'
            assert page.locator('workout-item:has(.workout--name:text-is("Ramp test")) .nf-card-edit').count() == 0, 'an FTP test can be edited'
            page.locator(f'{card} .workout--summary').click()
            page.locator(f'{card} .nf-card-edit').dispatch_event('pointerup')
            page.wait_for_timeout(400)
            assert page.inner_text(f'{ed} .nf-editor-head h2') == 'Edit “E2E created”', page.inner_text(f'{ed} .nf-editor-head h2')
            powers = page.evaluate(f"[...document.querySelectorAll('{ed} [name=power]')].map(e => e.value)")
            assert powers == ['200', '150'], f'the saved intervals did not come back: {powers}'
            ranges = page.evaluate(f"[...document.querySelectorAll('{ed} [name=rangeLow], {ed} [name=rangeHigh]')].map(e => e.value)")
            assert ranges == ['', '', '120', '180'], f'the range did not come back: {ranges}'
            page.fill(f'{ed} [name="name"]', 'E2E edited')
            page.fill(f'{ed} [data-row="1"] [name="power"]', '160')
            click(page, f'{ed} [data-action="save"]')
            page.wait_for_timeout(800)
            shown = page.evaluate("[...document.querySelectorAll('workout-item')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.querySelector('.workout--name').textContent.trim())")
            assert 'E2E edited' in shown and 'E2E created' not in shown, f'Save changes did not replace it: {shown}'
            # picked for Ride, it has Edit workout there too
            page.locator('workout-item:has(.workout--name:text-is("E2E edited")) .nf-card-ride').dispatch_event('pointerup')
            page.wait_for_timeout(400)
            click(page, 'nofun-ride-flow [data-action="edit"]')
            page.wait_for_timeout(300)
            assert page.inner_text(f'{ed} .nf-editor-head h2') == 'Edit “E2E edited”', 'Edit workout on Ride did not open it'
            click(page, f'{ed} [data-action="clear"]')
            click(page, f'{ed} [data-action="clear"]')
            go(page, 'Library')
            click(page, 'nofun-library-tools [data-filter="all"]')
            tab(page, 'report')
            assert page.locator('#view--workouts-report activity-list').count() == 1, 'your rides are not in Rides'
            assert page.locator('#view--workouts-report laps-list').count() == 1
            inside = page.evaluate("""[...document.querySelectorAll('#view--workouts-report .power--zone-bar')].every(bar => {
                const b = bar.getBoundingClientRect(), c = bar.closest('.power--zone--item').getBoundingClientRect();
                return b.left >= c.left - 0.5 && b.right <= c.right + 0.5 && b.bottom <= c.bottom + 0.5; })""")
            assert inside, 'a zone bar is drawn outside its card'
            tab(page, 'library')
            assert page.locator('#home-page nofun-ride-tabs').count() == 0, 'Ride still has a tab row'
        _()

        @check('rides: one card per ride, Download FIT, Delete asks first')
        def _():
            go(page, 'Library')
            tab(page, 'report')
            rows = page.locator('#view--workouts-report activity-item.nf-ride')
            n = rows.count()
            assert n >= 1, 'no ride listed'
            first = rows.first
            assert first.locator('.activity--name').inner_text().strip(), 'a ride without its name'
            meta = first.locator('.nf-ride-meta').inner_text()
            assert ' · ' in meta and ('min' in meta or ' s' in meta), meta
            assert first.locator('.action--intervals').is_hidden() and first.locator('.action--strava').is_hidden(), 'account buttons shown'
            with page.expect_download() as download:
                click(page, '#view--workouts-report activity-item.nf-ride:first-child .action--download')
            assert download.value.suggested_filename.endswith('.fit'), download.value.suggested_filename
            assert first.locator('.nf-ride-confirm').is_hidden(), 'Delete without asking'
            click(page, '#view--workouts-report activity-item.nf-ride:first-child .nf-ride-delete')
            assert first.locator('.nf-ride-confirm').is_visible(), 'no confirmation for Delete'
            click(page, '#view--workouts-report activity-item.nf-ride:first-child .nf-ride-confirm')
            page.wait_for_timeout(300)
            assert rows.count() == n - 1, f'{rows.count()} rides after deleting one of {n}'
        _()

        @check('rides: the laps table, header and rows in the same columns, no empty sensor columns')
        def _():
          try:
            # a short ride with one skipped interval, so this ride has a lap
            go(page, 'Ride')
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"start\"]')?.click()")
            page.wait_for_timeout(3000)
            page.evaluate("document.querySelector('nofun-ride-hero [data-action=\"skip\"]').click()")
            page.wait_for_timeout(1500)
            go(page, 'Library')
            tab(page, 'report')
            laps = page.locator('#view--workouts-report .lap--item')
            info = page.evaluate("(() => { const f = document.querySelector('nofun-ride-flow'); return [f.view, f.status, document.querySelectorAll('.lap--item').length, document.querySelector('nofun-ride-hero [data-v=\"left\"]').textContent]; })()")
            assert laps.count() == 1, f'this ride has one lap so far, the table shows {laps.count()} {info}'
            assert page.locator('#view--workouts-report .nf-laps-empty').is_hidden()
            shape = page.evaluate("""(() => {
                const visible = (els) => [...els].filter(e => getComputedStyle(e).display !== 'none');
                const head = visible(document.querySelectorAll('#view--workouts-report .lap--header--item'));
                const row = visible(document.querySelector('#view--workouts-report .lap--item--inner').children);
                const lefts = (els) => els.map(e => Math.round(e.getBoundingClientRect().left));
                const h = document.querySelector('#view--workouts-report .laps--header');
                const r = document.querySelector('#view--workouts-report .lap--item--inner');
                const css = (e) => [getComputedStyle(e).display, getComputedStyle(e).gridTemplateColumns, Math.round(e.getBoundingClientRect().left)].join(' ');
                return { head: head.map(e => e.textContent.trim()), headLeft: lefts(head), rowLeft: lefts(row), css: [css(h), css(r), document.querySelectorAll('#view--workouts-report .laps--header').length, document.querySelectorAll('#view--workouts-report .lap--item--inner').length] };
            })()""")
            assert shape['head'] == ['#', 'Time', 'Power', 'Cadence', 'Heart rate'], shape['head']
            assert shape['headLeft'] == shape['rowLeft'], f"columns not aligned: {shape['headLeft']} vs {shape['rowLeft']} {shape['css']}"
          finally:
            go(page, 'Ride')
            page.click('#watch-pause', force=True)
            page.click('#watch-stop', force=True)
            page.wait_for_timeout(200)
            page.evaluate("document.querySelector('.nf-stop-dialog[open], .nf-stop-dialog') && document.querySelector('.nf-stop-dialog [data-action=\"end\"]').click()")
            page.wait_for_timeout(500)
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"new\"]')?.click()")
        _()

        @check('the end of the workout ends the ride: the timer stops, the summary shows')
        def _():
            zwo = Path(tempfile.mkdtemp()) / 'short.zwo'
            zwo.write_text(SHORT_ZWO)
            go(page, 'Library')
            tab(page, 'library')
            page.set_input_files('#workouts-page input[type="file"], input[type="file"]', str(zwo))
            page.wait_for_timeout(600)
            click(page, 'workout-item:has(.workout--name:text-is("E2E short")) .nf-card-ride')
            assert page.evaluate("document.querySelector('.page.active')?.getAttribute('page')") == 'home'
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"start\"]').click()")
            page.wait_for_timeout(4000)
            graph = page.evaluate("[document.querySelector('workout-graph .nf-trace-power')?.getAttribute('d') ?? '', !document.querySelector('workout-graph .nf-trace-legend')?.hidden]")
            assert graph[0].startswith('M') and graph[1], f'no power line on the workout graph: {graph}'
            labels = page.evaluate("[...document.querySelectorAll('nofun-ride-hero .nf-lap-stats > p')].map(e => e.getAttribute('aria-label') ?? e.querySelector('.nf-hero-label').title)")
            assert labels == ['Average power', 'Normalized power', 'Average cadence'], labels
            page.wait_for_timeout(6000)
            state = page.evaluate("(() => { const f = document.querySelector('nofun-ride-flow'); return [f.view, f.status]; })()")
            assert state == ['done', 'stopped'], f'the ride goes on after the workout: {state}'
            assert not page.locator('.nf-stop-dialog').is_visible(), 'the end of the workout asked to confirm Stop'
            time = lambda: page.evaluate("document.querySelector('nofun-ride-flow .nf-stat-value')?.textContent")
            first = time()
            assert first == '0:08', f'ride time {first}, the workout is 8 s'
            page.wait_for_timeout(2000)
            elapsed = page.evaluate("document.querySelector('nofun-ride-hero [data-v=\"elapsed\"]').textContent")
            assert time() == first and elapsed == '0:00', f'the timer still runs: {time()} {elapsed}'
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"new\"]')?.click()")
        _()

        @check('ride: -/+ hold until the next interval, Hold keeps the target, one tap gives it back')
        def _():
          v = lambda key: page.evaluate(f"document.querySelector('nofun-ride-hero [data-v=\"{key}\"]').textContent")
          try:
            zwo = Path(tempfile.mkdtemp()) / 'override.zwo'
            zwo.write_text(OVERRIDE_ZWO)
            go(page, 'Library')
            tab(page, 'library')
            page.set_input_files('#workouts-page input[type="file"], input[type="file"]', str(zwo))
            page.wait_for_timeout(600)
            click(page, 'workout-item:has(.workout--name:text-is("E2E override")) .nf-card-ride')
            assert v('workout-left') == '1:10', f'before the start Left is the whole workout: {v("workout-left")}'
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"start\"]').click()")
            page.wait_for_timeout(1500)
            first = int(v('target').split()[0])
            for _ in range(3):
                page.click('#power-target-inc')
            mine = int(v('target').split()[0])
            assert mine > first and v('target-label') == 'Your target', (first, mine, v('target-label'))
            assert v('follow').startswith('↺ Workout'), v('follow')
            page.wait_for_timeout(11000)  # ~13 s: the warm-up ramp is on its second step
            assert int(v('target').split()[0]) == mine, f'the ramp took the target back: {v("target")} instead of {mine}'
            page.wait_for_timeout(11000)  # ~24 s: the next interval
            back = int(v('target').split()[0])
            assert back != mine and v('target-label') == 'Target', f'the next interval did not follow the workout: {v("target")}'
            click(page, '.nf-hold')
            page.click('#power-target-inc')
            held = int(v('target').split()[0])
            assert v('target-label') == 'Held' and page.get_attribute('.nf-hold', 'aria-pressed') == 'true'
            page.wait_for_timeout(10000)  # ~34 s: one more interval
            assert int(v('target').split()[0]) == held, f'Hold let the workout change the target: {v("target")}'
            click(page, 'nofun-ride-hero [data-action="follow"]')
            assert page.get_attribute('.nf-hold', 'aria-pressed') == 'false' and v('target-label') == 'Target'
            assert int(v('target').split()[0]) != held
            left, elapsed = v('workout-left'), v('elapsed')
            assert left.startswith('0:') and 25 < int(left[2:]) < 45 and elapsed != '0:00', (left, elapsed)
          finally:
            page.click('#watch-pause', force=True)
            page.click('#watch-stop', force=True)
            page.wait_for_timeout(200)
            page.evaluate("document.querySelector('.nf-stop-dialog [data-action=\"end\"]')?.click()")
            page.wait_for_timeout(500)
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"new\"]')?.click()")
        _()

        @check('auto pause: stop pedalling for 5 s and the ride pauses, pedal and it goes on')
        def _():
          feed = lambda c, w: page.evaluate(f"(() => {{ clearInterval(window.__e2eFeed); window.__e2eFeed = setInterval(() => {{ window.dispatchEvent(new CustomEvent('cadence', {{detail: {{data: {c}}}}})); window.dispatchEvent(new CustomEvent('power', {{detail: {{data: {w}}}}})); }}, 500); }})()")
          state = lambda: page.evaluate("(() => { const b = document.querySelector('nofun-ride-hero [data-v=paused]'); return [document.querySelector('nofun-ride-flow').status, b.hidden ? '' : b.textContent]; })()")
          try:
            go(page, 'You')
            click(page, '#link--settings-settings')
            assert page.get_attribute('auto-pause [data-seconds="5"]', 'aria-pressed') == 'true', 'auto pause is not on, after 5 s, by default'
            go(page, 'Ride')
            # the same choice on the start screen, under Start
            click(page, 'nofun-ride-flow [data-pause="3"]')
            go(page, 'You')
            click(page, '#link--settings-settings')
            assert page.get_attribute('auto-pause [data-seconds="3"]', 'aria-pressed') == 'true', 'the start screen choice did not reach You'
            click(page, 'auto-pause [data-seconds="5"]')
            go(page, 'Ride')
            assert page.get_attribute('nofun-ride-flow [data-pause="5"]', 'aria-pressed') == 'true'
            feed(90, 150)
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"start\"]')?.click()")
            page.wait_for_timeout(2500)
            assert state() == ['started', ''], state()
            feed(0, 130)  # stopped pedalling: the flywheel still shows watts
            page.wait_for_timeout(6500)
            assert state()[0] == 'paused' and 'stopped pedalling' in state()[1], f'no auto pause: {state()}'
            feed(88, 160)
            page.wait_for_timeout(2000)
            assert state() == ['started', ''], f'pedalling did not go on: {state()}'
          finally:
            page.evaluate("clearInterval(window.__e2eFeed)")
            page.click('#watch-pause', force=True)
            page.click('#watch-stop', force=True)
            page.wait_for_timeout(200)
            page.evaluate("document.querySelector('.nf-stop-dialog [data-action=\"end\"]')?.click()")
            page.wait_for_timeout(500)
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"new\"]')?.click()")
        _()

        @check('pages scroll only when what is on them needs it')
        def _():
          try:
            go(page, 'Library')
            for view in ['report', 'editor']:
                tab(page, view)
                for width, height in [(1280, 800), (790, 1420), (1077, 1760)]:
                    page.set_viewport_size({'width': width, 'height': height})
                    page.wait_for_timeout(250)
                    extra = page.evaluate("document.scrollingElement.scrollHeight - innerHeight")
                    assert extra <= 1, f'{view} at {width}x{height} scrolls {extra}px with nothing to show'
          finally:
            page.set_viewport_size({'width': 1280, 'height': 900})
            page.wait_for_timeout(250)
            tab(page, 'library')
        _()

        @check('a ride survives a reload: paused where it was, Resume goes on, End and save keeps it all')
        def _():
          flow = lambda: page.evaluate("(() => { const f = document.querySelector('nofun-ride-flow'); return [document.querySelector('.page.active')?.getAttribute('page'), f.view, f.status]; })()")
          seconds = lambda: (lambda t: int(t.split(':')[0]) * 60 + int(t.split(':')[1]))(page.evaluate("document.querySelector('nofun-ride-hero [data-v=elapsed]').textContent"))
          try:
            zwo = Path(tempfile.mkdtemp()) / 'keep.zwo'
            zwo.write_text(KEEP_ZWO)
            go(page, 'Library')
            tab(page, 'library')
            page.set_input_files('#workouts-page input[type="file"], input[type="file"]', str(zwo))
            page.wait_for_timeout(600)
            click(page, 'workout-item:has(.workout--name:text-is("E2E keep")) .nf-card-ride')
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"start\"]').click()")
            page.wait_for_timeout(12500)
            before = seconds()
            page.mouse.click(5, 5)
            page.reload(wait_until='load')
            page.wait_for_timeout(2500)
            assert flow() == ['home', 'resume', 'paused'], f'after a reload mid-ride: {flow()}'
            assert 'E2E keep' in bottom_bar(page), f'another workout took its place: {bottom_bar(page)}'
            after = seconds()
            assert abs(after - before) <= 1, f'it came back at {after} s, it was at {before} s'
            assert 'interval 2 of 3' in text(page, 'nofun-ride-flow .nf-resume'), text(page, 'nofun-ride-flow .nf-resume')
            click(page, 'nofun-ride-flow [data-action="resume"]')
            page.wait_for_timeout(2200)
            assert flow()[1:] == ['riding', 'started'] and seconds() >= after + 2, f'Resume did not go on: {flow()} {seconds()}'
            page.click('#watch-pause', force=True)
            page.click('#watch-stop', force=True)
            page.wait_for_timeout(200)
            click(page, '.nf-stop-dialog [data-action="end"]')
            page.wait_for_timeout(600)
            time = page.evaluate("document.querySelector('nofun-ride-flow .nf-stat-value').textContent")
            assert int(time.split(':')[1]) >= after + 2, f'the summary lost the ride before the reload: {time}'
            page.reload(wait_until='load')
            page.wait_for_timeout(2500)
            assert flow()[1:] != ['resume', 'paused'], 'a saved ride came back'
            # Discard: two taps, nothing saved, nothing comes back
            go(page, 'Ride')
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"new\"]')?.click()")
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"start\"]').click()")
            page.wait_for_timeout(3500)
            page.mouse.click(5, 5)
            page.reload(wait_until='load')
            page.wait_for_timeout(2500)
            assert flow()[1:] == ['resume', 'paused'], flow()
            click(page, 'nofun-ride-flow [data-action="discard"]')
            assert flow()[1] == 'resume', 'one tap discarded the ride'
            click(page, 'nofun-ride-flow [data-action="discard"]')
            page.wait_for_timeout(300)
            assert flow()[1:] == ['ready', 'stopped'], flow()
            page.reload(wait_until='load')
            page.wait_for_timeout(2500)
            assert flow()[1:] != ['resume', 'paused'], 'a discarded ride came back'
          finally:
            if flow()[2] != 'stopped':
                page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"discard\"]')?.click(); document.querySelector('nofun-ride-flow [data-action=\"discard\"]')?.click()")
            page.evaluate("document.querySelector('nofun-ride-flow [data-action=\"new\"]')?.click()")
        _()

        @check('settings: options and devices are there, More sensors opens')
        def _():
            go(page, 'Settings')
            click(page, '#link--settings-settings')
            assert page.locator('.connection-switch--label:text-is("Trainer")').count() == 1
            assert not page.locator('#ftp-settings').is_visible() and not page.locator('#weight-settings').is_visible(), 'FTP and weight twice in You'
            click(page, '.nf-more-sensors > summary')
            assert page.get_attribute('.nf-more-sensors', 'open') is not None
            assert page.locator('.option--name:text-is("Auto Start")').count() == 1
        _()

        @check('profile: both FTP tests, export backup')
        def _():
            click(page, '#link--settings-profile')
            assert page.locator('#link--settings-profile').inner_text().strip().lower() == 'profile'
            page.wait_for_timeout(300)
            assert page.locator('nofun-profile [data-action="ramp"]').count() == 1
            assert page.locator('nofun-profile [data-action="twenty"]').count() == 1
            with page.expect_download() as download:
                click(page, 'nofun-profile [data-action="export"]')
            data = json.loads(Path(download.value.path()).read_text())
            assert data['format'] == 'nofun-backup' and 'nofun:plan-state' in data['data'], list(data['data'])
        _()

        @check('the last button of a page is not under the bottom bar')
        def _():
            hit = page.evaluate("""(() => {
                const e = document.querySelector('nofun-profile [data-action="import"]');
                for (const scroller of [document.scrollingElement, ...document.querySelectorAll('.wrapper')]) scroller.scrollTop = scroller.scrollHeight;
                const bar = document.querySelector('.fixed-bottom').getBoundingClientRect();
                return e.getBoundingClientRect().bottom <= bar.top; })()""")
            assert hit, 'covered by the bottom bar'
        _()

        @check('ramp test starts from the profile')
        def _():
            click(page, 'nofun-profile [data-action="ramp"]')
            page.wait_for_timeout(400)
            assert 'Ramp test' in bottom_bar(page), bottom_bar(page)
        _()

        @check('plan: every indoor ride can be ridden by hand, also before the plan starts')
        def _():
            page.evaluate("localStorage.setItem('nofun:plan-state', JSON.stringify({planId: 'comp-granfondo', start: '2026-11-16', done: {}}))")
            page.reload(wait_until='load')
            page.wait_for_timeout(1500)
            assert 'starts on Monday 16 November' in text(page, '.nf-today-title'), text(page, '.nf-today-title')
            assert page.locator('.nf-today [data-action="ride"]').count() == 1, 'no way to start before the plan'
            rides = page.locator('.nf-day:not(.nf-rest):not(.nf-outdoor) [data-action="ride"], .nf-day.nf-outdoor [data-action="ride"]').count()
            trainer = page.evaluate("[...document.querySelectorAll('.nf-day')].filter(d => d.querySelector('svg.nf-profile')).length")
            assert rides == trainer and trainer > 0, f'{rides} buttons for {trainer} indoor rides'
            click(page, '.nf-day [data-action="ride"]')
            assert page.evaluate("document.querySelector('.page.active')?.getAttribute('page')") == 'home'
            assert 'W1' in bottom_bar(page), bottom_bar(page)
            page.evaluate("localStorage.setItem('nofun:plan-state', JSON.stringify({planId: 'new-granfondo', start: '2026-10-26', done: {}}))")
        _()

        @check('the plan survives a reload')
        def _():
            page.reload(wait_until='load')
            page.wait_for_timeout(1200)
            assert page.evaluate("document.querySelector('.page.active')?.getAttribute('page')") == 'plan'
            assert text(page, 'nofun-plan .nf-h1') == 'Granfondo · Rookie'
        _()

        @check('no JavaScript errors')
        def _():
            assert not errors, errors
        _()

        @check('works at phone width')
        def _():
            page.set_viewport_size({'width': 390, 'height': 844})
            page.wait_for_timeout(300)
            width = page.evaluate('document.documentElement.scrollWidth')
            assert width <= 392, f'page is {width}px wide'
        _()
        browser.close()
    server.shutdown()
    failed = [n for n, e in results if e and n not in KNOWN]
    known = [n for n, e in results if e and n in KNOWN]
    fixed = [n for n, e in results if not e and n in KNOWN]
    print(f'\n{len(results) - len(failed) - len(known)} passed, {len(failed)} failed, {len(known)} known bugs')
    for n in fixed:
        print(f'fixed now, remove from KNOWN: {n}')
    sys.exit(1 if failed else 0)

if __name__ == '__main__':
    main()

