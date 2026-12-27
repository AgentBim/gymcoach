"""Run against the isolated floor-qa Vite config, not a deployed app."""
import argparse
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

parser = argparse.ArgumentParser()
parser.add_argument('--baseline', action='store_true')
parser.add_argument('--screenshots', type=Path)
args = parser.parse_args()
base = 'http://127.0.0.1:4179/scripts/floor-qa/'
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM'), args=['--no-sandbox'])
    for width, height in [(320, 568), (390, 844), (412, 915)]:
        page = browser.new_context(viewport={'width': width, 'height': height}, is_mobile=True, has_touch=True).new_page()
        page.route('**/*', lambda route: route.continue_() if route.request.url.startswith('http://127.0.0.1:4179/') else route.abort())
        page.goto(base)
        page.get_by_role('button', name='Start workout: Floor strength').tap()
        expect(page.get_by_role('heading', name='Glute Bridge')).to_be_visible()
        media = page.get_by_role('button', name='View Glute Bridge demonstration')
        if media.count() == 0:
            media = page.locator('.exercise-media-toggle')
        assert media.count() == 1, 'the fictional demo is required'
        media.tap()
        expect(page.locator('.exercise-media-frame').first).to_be_visible()
        progress = page.get_by_role('progressbar', name='Workout sets completed')
        next_set = page.get_by_role('button', name='Mark set 1 done', exact=True)
        action = page.get_by_role('button', name='Glute Bridge, set 1, mark complete') if args.baseline else next_set
        rect = action.bounding_box()
        footer_top = page.locator('.workout-session-footer').bounding_box()['y']
        reachable = action.evaluate('(el) => {const r = el.getBoundingClientRect(); return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button") === el}')
        print(json.dumps({'viewport': [width, height], 'taps_to_first_exercise': 1, 'scroll_y': page.evaluate('scrollY'), 'set_rect': rect, 'footer_top': footer_top, 'set_action_reachable': reachable}))
        if args.screenshots:
            args.screenshots.mkdir(exist_ok=True, parents=True)
            page.screenshot(path=args.screenshots / f'{width}.png')
        if not args.baseline:
            assert reachable and rect['height'] >= 48
            page.evaluate('window.floorQa.setPreviewFailure(true)')
            expect(next_set).to_be_disabled()
            page.get_by_role('button', name='Retry workout').tap()
            expect(next_set).to_be_enabled()
        action.tap()
        expect(progress).to_have_attribute('aria-valuenow', '1')
        page.reload()
        expect(progress).to_have_attribute('aria-valuenow', '1')
        if args.baseline:
            page.context.close()
            continue
        # Return through the visible Today entry after a page reopen.
        page.get_by_role('link', name='Save and leave workout').tap()
        page.get_by_role('button', name='Resume workout: Floor strength').tap()
        expect(progress).to_have_attribute('aria-valuenow', '1')
        expect(page.get_by_role('timer', name='Rest time remaining')).to_be_visible()
        page.get_by_role('button', name='Skip rest').tap()
        page.get_by_role('button', name='Mark set 2 done', exact=True).tap()
        expect(page.get_by_role('heading', name='Box Squat')).to_be_visible()
        page.get_by_role('button', name='Mark set 1 done', exact=True).tap()
        # Do not count an accidental tap on the re-labeled button across exercises.
        expect(progress).to_have_attribute('aria-valuenow', '2')
        page.wait_for_timeout(410)
        page.get_by_role('button', name='Mark set 1 done', exact=True).tap()
        expect(progress).to_have_attribute('aria-valuenow', '3')
        page.get_by_role('button', name='Finish workout', exact=True).tap()
        page.get_by_role('button', name='Effort 4', exact=True).tap()
        page.get_by_role('button', name='Send to Coach').tap()
        expect(page.get_by_text('could not confirm delivery', exact=False)).to_be_visible()
        page.get_by_role('button', name='Retry saved submission').tap()
        expect(page.get_by_role('heading', name='Workout sent')).to_be_visible()
        requests, receipts = page.evaluate('[floorQa.requests, floorQa.receipts.size]')
        assert len(requests) == 2 and requests[0] == requests[1] and receipts == 1, (requests, receipts)
        print(f'{width}px: reopen, stale blocking, timers, and identical retry passed')
        page.context.close()
