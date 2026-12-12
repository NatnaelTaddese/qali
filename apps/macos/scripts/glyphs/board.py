"""The soft line glyph source: every glyph's outline and solid SVG on the
24pt grid, as drawn on the "Qali Mac dock icons" design canvas.

`python3 board.py [out.dc.html]` writes the canvas board (MoreIcons.dc.html);
`python3 catalog.py` turns the same source into the app's GlyphCatalog.swift.
"""
import math, html, sys
OUT = sys.argv[1] if len(sys.argv) > 1 and __name__ == '__main__' else None

def gear(r_in=6.9, r_out=9.2, teeth=8):
    pts = []
    for k in range(teeth):
        a = k * 360 / teeth
        for d, r in ((-15, r_in), (-8.5, r_out), (8.5, r_out), (15, r_in)):
            t = math.radians(a + d)
            pts.append((12 + r * math.cos(t), 12 + r * math.sin(t)))
    return 'M' + 'L'.join(f'{x:.2f} {y:.2f}' for x, y in pts) + 'z'
GEAR = gear()

CAL = '<rect class="l" x="3.5" y="5" width="17" height="15.5" rx="5"/><path class="l" d="M8 3v3.5M16 3v3.5M3.5 10.5h17"/>'
CALB = '<path class="l" d="M11.5 20H8.5a5 5 0 0 1-5-5V10a5 5 0 0 1 5-5h7a5 5 0 0 1 5 5v1.5M8 3v3.5M15.5 3v3.5"/>'
BELL = 'M5 17.5L6.5 15.8V11a5.5 5.5 0 0 1 11 0v4.8l1.5 1.7z'
TRI = 'M10.3 4.6a2 2 0 0 1 3.4 0l7 12.2a2 2 0 0 1-1.7 3H5a2 2 0 0 1-1.7-3z'
SEAL = 'M12 3l2.4 1.6 2.9-.1 1 2.7 2.3 1.8-.8 2.8.8 2.8-2.3 1.8-1 2.7-2.9-.1L12 21l-2.4-1.6-2.9.1-1-2.7-2.3-1.8.8-2.8-.8-2.8 2.3-1.8 1-2.7 2.9.1z'
FLAG = 'M6 5c3-1.8 5.5 1.8 8.5 0 1.6-.9 3.1-.9 4.5-.4v8.6c-1.4-.5-2.9-.5-4.5.4-3 1.8-5.5-1.8-8.5 0z'
CROWN = 'M5 18L3.6 8.6l4.7 3.5L12 6l3.7 6.1 4.7-3.5L19 18z'
BOLT = 'M13.5 3L5.5 13.5h6l-1 7.5 8-10.5h-6z'
MOON = 'M10.40 5.40A7.8 7.8 0 1 0 18.28 13.77A6.0 6.0 0 0 1 10.40 5.40z'
STAR = 'M16.4 6.6Q16.9 8.7 19.0 9.2Q16.9 9.7 16.4 11.799999999999999Q15.899999999999999 9.7 13.799999999999999 9.2Q15.899999999999999 8.7 16.4 6.6z'
RAYS = 'M12 2.8v1.7M12 19.5v1.7M2.8 12h1.7M19.5 12h1.7M5.5 5.5l1.2 1.2M17.3 17.3l1.2 1.2M5.5 18.5l1.2-1.2M17.3 6.7l1.2-1.2'
VID = 'M15.5 10.5l4.2-2.6c.6-.4 1.3.1 1.3.8v6.6c0 .7-.7 1.2-1.3.8l-4.2-2.6'
TRAY = 'M3.5 13.5l2.7-6.6A3 3 0 0 1 9 5h6a3 3 0 0 1 2.8 1.9l2.7 6.6v3.5a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3z'
TRAYIN = 'M3.5 13.5h4.3l1.2 2.5h6l1.2-2.5h4.3'

# (id, label, sf, outline, solid or None)
GROUPS = [
 ('Event details', 'The detail panel and the event form', [
  ('clock', 'Time', 'clock', '<circle class="l" cx="12" cy="12" r="8.5"/><path class="l" d="M12 7.5V12l3 2"/>', '<circle class="fs" cx="12" cy="12" r="8.5"/><path class="k" d="M12 7.5V12l3 2"/>'),
  ('repeat', 'Repeat', 'repeat', '<path class="l" d="M4.5 12a6.5 6.5 0 0 1 6.5-6.5h6M14.5 3l2.6 2.5-2.6 2.5M19.5 12a6.5 6.5 0 0 1-6.5 6.5H7M9.5 21l-2.6-2.5 2.6-2.5"/>', None),
  ('guests', 'Guests', 'person.2', '<circle class="l" cx="9" cy="8.5" r="3.2"/><path class="l" d="M3.5 19.5a5.5 5.5 0 0 1 11 0"/><circle class="l" cx="16.6" cy="9" r="2.5"/><path class="l" d="M16.2 14.2c2.8-.3 5 1.9 5 5.3"/>', None),
  ('place', 'Location', 'mappin.and.ellipse', '<path class="l" d="M12 20.5s-6.5-5.4-6.5-10.8a6.5 6.5 0 0 1 13 0c0 5.4-6.5 10.8-6.5 10.8z"/><circle class="l" cx="12" cy="9.8" r="2.2"/>', None),
  ('video', 'Video call', 'video', f'<rect class="l" x="3" y="6.5" width="12.5" height="11" rx="3.5"/><path class="l" d="{VID}"/>', f'<rect class="fs" x="3" y="6.5" width="12.5" height="11" rx="3.5"/><path class="fs" d="{VID}"/>'),
  ('reminder', 'Reminder', 'bell', f'<path class="l" d="{BELL}M12 3v2.5M9.8 20.3q2.2 2.6 4.4 0"/>', f'<path class="fs" d="{BELL}"/><path class="l" d="M12 3v2.5M9.8 20.3q2.2 2.6 4.4 0"/>'),
  ('notes', 'Notes', 'text.alignleft', '<path class="l" d="M5 7h14M5 12h10M5 17h12"/>', None),
  ('zone', 'Time zone', 'globe', '<circle class="l" cx="12" cy="12" r="8.5"/><path class="l" d="M3.5 12h17M12 3.5c-2.5 2.4-3.7 5.3-3.7 8.5s1.2 6.1 3.7 8.5c2.5-2.4 3.7-5.3 3.7-8.5S14.5 5.9 12 3.5z"/>', None),
  ('lock', 'Private', 'lock', '<rect class="l" x="5" y="10.5" width="14" height="10" rx="3.5"/><path class="l" d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/><circle cx="12" cy="15.5" r="1.4" fill="currentColor"/>', None),
  ('link', 'Link', 'link', '<path class="l" d="M10.5 13.5a3.6 3.6 0 0 0 5.1 0l3-3a3.6 3.6 0 0 0-5.1-5.1l-1 1M13.5 10.5a3.6 3.6 0 0 0-5.1 0l-3 3a3.6 3.6 0 0 0 5.1 5.1l1-1"/>', None),
  ('mail', 'Email', 'envelope', '<rect class="l" x="3" y="5.5" width="18" height="13" rx="4"/><path class="l" d="M6 9l6 4.5L18 9"/>', None),
  ('crown', 'Organiser', 'crown', f'<path class="l" d="{CROWN}"/>', f'<path class="fs" d="{CROWN}"/>'),
  ('calendar', 'Calendar', 'calendar', CAL, None),
 ]),
 ('Actions', 'Buttons, menus and pickers', [
  ('edit', 'Edit', 'pencil', '<path class="l" d="M15 5l4 4L9 19l-4.8.8.8-4.8zM12.8 7.2l4 4"/>', None),
  ('trash', 'Delete', 'trash', '<path class="l" d="M4.5 7h15M9.5 7V5.5A1.5 1.5 0 0 1 11 4h2a1.5 1.5 0 0 1 1.5 1.5V7M6.5 7l.8 10.6a3 3 0 0 0 3 2.9h3.4a3 3 0 0 0 3-2.9L17.5 7M10.3 11v5M13.7 11v5"/>', None),
  ('copy', 'Copy', 'doc.on.doc', '<rect class="l" x="8.5" y="8.5" width="12" height="12" rx="3.5"/><path class="l" d="M15.5 5.3A3.5 3.5 0 0 0 12.3 3H7a3.5 3.5 0 0 0-3.5 3.5v5.3a3.5 3.5 0 0 0 2.2 3.2"/>', None),
  ('share', 'Share', 'square.and.arrow.up', '<path class="l" d="M8 10h-.5A3.5 3.5 0 0 0 4 13.5v3A3.5 3.5 0 0 0 7.5 20h9a3.5 3.5 0 0 0 3.5-3.5v-3A3.5 3.5 0 0 0 16.5 10H16M12 14V3.5M8.5 7L12 3.5 15.5 7"/>', None),
  ('compose', 'New chat', 'square.and.pencil', '<path class="l" d="M11 4.5H8A4.5 4.5 0 0 0 3.5 9v7A4.5 4.5 0 0 0 8 20.5h7a4.5 4.5 0 0 0 4.5-4.5v-3M17.6 3.6a2 2 0 0 1 2.8 2.8L13 13.8l-3.5.7.7-3.5z"/>', None),
  ('plus', 'Add', 'plus', '<path class="l" d="M12 5.5v13M5.5 12h13"/>', None),
  ('minus', 'Remove', 'minus', '<path class="l" d="M5.5 12h13"/>', None),
  ('search', 'Search', 'magnifyingglass', '<circle class="l" cx="10.8" cy="10.8" r="6.3"/><path class="l" d="M15.6 15.6L20 20"/>', None),
  ('refresh', 'Retry', 'arrow.clockwise', '<path class="l" d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4"/>', None),
  ('close', 'Close', 'xmark', '<path class="l" d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>', None),
  ('check', 'Done', 'checkmark', '<path class="l" d="M5.5 12.5l4.2 4.2 8.8-9.4"/>', None),
  ('right', 'Next', 'chevron.right', '<path class="l" d="M10 6l6 6-6 6"/>', None),
  ('down', 'More', 'chevron.down', '<path class="l" d="M6 10l6 6 6-6"/>', None),
  ('updown', 'Pick', 'chevron.up.chevron.down', '<path class="l" d="M8 9.5l4-4 4 4M8 14.5l4 4 4-4"/>', None),
  ('sliders', 'Options', 'slider.horizontal.3', '<path class="l" d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle class="l" cx="15" cy="7" r="2.2"/><circle class="l" cx="9" cy="17" r="2.2"/>', None),
  ('signout', 'Sign out', 'rectangle.portrait.and.arrow.right', '<path class="l" d="M13 4.5H8.5A3.5 3.5 0 0 0 5 8v8a3.5 3.5 0 0 0 3.5 3.5H13M10.5 12h10M17 8.5l3.5 3.5-3.5 3.5"/>', None),
 ]),
 ('Tasks', 'Rows, the task detail and quick add', [
  ('todo', 'To do', 'circle', '<circle class="l" cx="12" cy="12" r="8"/>', '<circle cx="12" cy="12" r="9" fill="#5DC879"/><path class="gk" d="M8.2 12.3l2.6 2.6 5-5.6"/>'),
  ('flag', 'Priority', 'flag', f'<path class="l" d="{FLAG}M6 20.5V4.5"/>', f'<path d="{FLAG}" fill="#EF373D"/><path class="l" d="M6 20.5V4.5"/>'),
  ('due', 'Due', 'alarm', '<circle class="l" cx="12" cy="13" r="7.5"/><path class="l" d="M12 9.5V13l2.5 1.8"/><path class="r" d="M4.5 5.5l2.5-2M19.5 5.5l-2.5-2"/>', '<circle class="fs" cx="12" cy="13" r="7.5"/><path class="k" d="M12 9.5V13l2.5 1.8"/><path class="r" d="M4.5 5.5l2.5-2M19.5 5.5l-2.5-2"/>'),
  ('recur', 'Recurring', 'arrow.triangle.2.circlepath', '<path class="l" d="M5 12a7 7 0 0 1 12.2-4.7M17.8 3.8v3.9h-3.9M19 12a7 7 0 0 1-12.2 4.7M6.2 20.2v-3.9h3.9"/>', None),
  ('list', 'List', 'number', '<path class="l" d="M9.5 4.5L8 19.5M16 4.5l-1.5 15M4.5 9h15M4 15h15"/>', None),
  ('bullets', 'Checklist', 'list.bullet', '<circle cx="5.5" cy="7" r="1.5" fill="currentColor"/><circle cx="5.5" cy="12" r="1.5" fill="currentColor"/><circle cx="5.5" cy="17" r="1.5" fill="currentColor"/><path class="l" d="M9.5 7h10M9.5 12h10M9.5 17h10"/>', None),
  ('inbox', 'Inbox', 'tray', f'<path class="l" d="{TRAY}"/><path class="l" d="{TRAYIN}"/>', None),
  ('requests', 'Requests', 'tray.full', f'<path class="l" d="{TRAY}"/><path class="l" d="{TRAYIN}M8.5 9.5h7"/>', None),
 ]),
 ('Assistant and booking', 'The assistant panel, proposals and the booking link', [
  ('sparkle', 'Assistant', 'sparkle', '<path class="l" d="M12 3.5c.6 4.6 3.9 7.9 8.5 8.5-4.6.6-7.9 3.9-8.5 8.5-.6-4.6-3.9-7.9-8.5-8.5 4.6-.6 7.9-3.9 8.5-8.5z"/>', '<path class="fs" d="M12 3.5c.6 4.6 3.9 7.9 8.5 8.5-4.6.6-7.9 3.9-8.5 8.5-.6-4.6-3.9-7.9-8.5-8.5 4.6-.6 7.9-3.9 8.5-8.5z"/>'),
  ('bolt', 'Auto mode', 'bolt', f'<path class="l" d="{BOLT}"/>', f'<path class="fs" d="{BOLT}"/>'),
  ('history', 'History', 'clock.arrow.circlepath', '<path class="l" d="M4 12a8 8 0 1 0 2.4-5.7M4 4.5v4h4M12 8v4l2.8 1.8"/>', None),
  ('chat', 'Message', 'bubble.left.and.text.bubble.right', '<path class="l" d="M7.5 18.5H7A3.5 3.5 0 0 1 3.5 15V8.5A3.5 3.5 0 0 1 7 5h10a3.5 3.5 0 0 1 3.5 3.5V15a3.5 3.5 0 0 1-3.5 3.5h-5l-4.5 3zM8 10h8M8 13.5h5"/>', None),
  ('caladd', 'Add event', 'calendar.badge.plus', CALB + '<path class="r" d="M17.5 14v6M14.5 17h6"/>', None),
  ('calminus', 'Cancel event', 'calendar.badge.minus', CALB + '<path class="r" d="M14.5 17h6"/>', None),
  ('calclock', 'Move event', 'calendar.badge.clock', CALB + '<circle class="r" cx="17" cy="17" r="4.6"/><path class="r" d="M17 15v2.2l1.4 1"/>', None),
  ('day', 'Availability', 'calendar.day.timeline.left', '<rect class="l" x="3.5" y="4" width="17" height="16.5" rx="5"/><path class="l" d="M7.5 9h6M7.5 12.5h9M7.5 16h4"/>', None),
  ('hand', 'Pick times', 'hand.draw', '<path class="l" d="M3.5 15.5c2.5-5.5 4.5-7.5 5.8-6.4 1.5 1.3-1.6 6.4.3 7.3 1.9.9 3.6-5.6 6.2-5.6 1.7 0 1.6 2.6 1.2 4.2M19 18.5h1.5"/>', None),
  ('seal', 'Verified', 'checkmark.seal', f'<path class="l" d="{SEAL}"/><path class="l" d="M8.8 12.2l2.2 2.2 4.2-4.6"/>', f'<path class="fs" style="fill:#5DC879;stroke:#5DC879" d="{SEAL}"/><path class="gk" d="M8.8 12.2l2.2 2.2 4.2-4.6"/>'),
  ('shield', 'Privacy', 'checkmark.shield', '<path class="l" d="M12 3.5l7 2.6v5.6c0 4.3-2.9 7.6-7 9-4.1-1.4-7-4.7-7-9V6.1zM8.8 12.2l2.2 2.2 4.2-4.4"/>', None),
 ]),
 ('Settings and account', 'Settings sidebar, account panel and menu bar', [
  ('gear', 'Settings', 'gearshape', f'<path class="l" d="{GEAR}"/><circle class="l" cx="12" cy="12" r="2.8"/>', f'<path class="fs" d="{GEAR}"/><circle class="kf" cx="12" cy="12" r="2.8"/>'),
  ('account', 'Account', 'person.crop.circle', '<circle class="l" cx="12" cy="12" r="8.5"/><circle class="l" cx="12" cy="10" r="3"/><path class="l" d="M6.6 18.2a6.2 6.2 0 0 1 10.8 0"/>', '<circle class="fs" cx="12" cy="12" r="8.5"/><circle class="kf" cx="12" cy="10" r="3.2"/><path class="kf" d="M6.2 18.2a6.4 6.4 0 0 1 11.6 0 8.4 8.4 0 0 1-11.6 0z"/>'),
  ('addacct', 'Link account', 'person.crop.circle.badge.plus', '<circle class="l" cx="10" cy="8" r="3.5"/><path class="l" d="M3.5 19.5a6.8 6.8 0 0 1 10.5-5.7"/><path class="r" d="M18 13.5v6M15 16.5h6"/>', None),
  ('help', 'Help', 'questionmark.circle', '<circle class="l" cx="12" cy="12" r="8.5"/><path class="l" d="M9.6 9.6a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2 1-1.2 1.8v.3"/><circle cx="12" cy="16.9" r="1.3" fill="currentColor"/>', None),
  ('menubar', 'Menu bar', 'menubar.rectangle', '<rect class="l" x="3" y="5" width="18" height="14" rx="4"/><path class="l" d="M3 9.5h18"/>', None),
  ('wifi', 'Offline', 'wifi', '<path class="l" d="M4 9.5a11.5 11.5 0 0 1 16 0M7 13a7 7 0 0 1 10 0"/><circle cx="12" cy="17" r="1.6" fill="currentColor"/>', None),
 ]),
 ('Status and time', 'Toasts, the update pill and the zone rail', [
  ('sun', 'Day', 'sun.max', f'<circle class="l" cx="12" cy="12" r="3.8"/><path class="l" d="{RAYS}"/>', f'<circle class="fs" cx="12" cy="12" r="4.3"/><path class="l" d="{RAYS}"/>'),
  ('moon', 'Night', 'moon.stars', f'<path class="l" d="{MOON}"/><path class="fs" style="stroke-width:1" d="{STAR}"/><circle cx="20.2" cy="4.6" r="1.15" fill="currentColor"/>', f'<path class="fs" d="{MOON}"/><path class="fs" style="stroke-width:1" d="{STAR}"/><circle cx="20.2" cy="4.6" r="1.15" fill="currentColor"/>'),
  ('warn', 'Warning', 'exclamationmark.triangle', f'<path class="l" d="{TRI}"/><path class="l" d="M12 9.5v3.8"/><circle cx="12" cy="16.6" r="1.3" fill="currentColor"/>', f'<path class="fs" d="{TRI}"/><path class="k" d="M12 9.5v3.8"/><circle class="kf" cx="12" cy="16.6" r="1.3"/>'),
  ('error', 'Error', 'exclamationmark.circle', '<circle class="l" cx="12" cy="12" r="8.5"/><path class="l" d="M12 7.8v4.8"/><circle cx="12" cy="16.2" r="1.3" fill="currentColor"/>', '<circle class="fs" cx="12" cy="12" r="8.5"/><path class="k" d="M12 7.8v4.8"/><circle class="kf" cx="12" cy="16.2" r="1.3"/>'),
  ('ok', 'Success', 'checkmark.circle', '<circle class="l" cx="12" cy="12" r="8.5"/><path class="l" d="M8.2 12.3l2.6 2.6 5-5.6"/>', '<circle cx="12" cy="12" r="9.7" fill="#5DC879"/><path class="gk" d="M8.2 12.3l2.6 2.6 5-5.6"/>'),
  ('update', 'Update', 'arrow.down.circle', '<circle class="l" cx="12" cy="12" r="8.5"/><path class="l" d="M12 7.5v8.5M8.5 12.5l3.5 3.5 3.5-3.5"/>', '<circle class="fs" cx="12" cy="12" r="8.5"/><path class="k" d="M12 7.5v8.5M8.5 12.5l3.5 3.5 3.5-3.5"/>'),
  ('plane', 'Travel', 'airplane', '<path class="l" d="M12 3c.9 0 1.5 1 1.5 2.3v4.2l6.5 3.8v1.9l-6.5-1.8v3.7l2.2 1.7v1.7L12 19.6l-3.7.9v-1.7l2.2-1.7v-3.7L4 15.2v-1.9l6.5-3.8V5.3C10.5 4 11.1 3 12 3z"/>', None),
 ]),
 ('More for the app', 'Small pieces the app needs that the first pass missed', [
  ('left', 'Back', 'chevron.left', '<path class="l" d="M14 6l-6 6 6 6"/>', None),
  ('up', 'Previous', 'chevron.up', '<path class="l" d="M6 14l6-6 6 6"/>', None),
  ('send', 'Send', 'arrow.up', '<path class="l" d="M12 19V5.5M6.5 11L12 5.5 17.5 11"/>', None),
  ('forward', 'Move', 'arrow.forward', '<path class="l" d="M5 12h13.5M13 6.5l5.5 5.5-5.5 5.5"/>', None),
  ('fcircle', 'Reschedule', 'arrow.forward.circle', '<circle class="l" cx="12" cy="12" r="8.5"/><path class="l" d="M7.8 12h8M12.6 8.6L16 12l-3.4 3.4"/>', None),
  ('unlock', 'Public', 'lock.open', '<rect class="l" x="5" y="10.5" width="14" height="10" rx="3.5"/><path class="l" d="M8.5 10.5V8a3.5 3.5 0 0 1 6.8-1.2"/><circle cx="12" cy="15.5" r="1.4" fill="currentColor"/>', None),
  ('xcircle', 'Discarded', 'xmark.circle', '<circle class="l" cx="12" cy="12" r="8.5"/><path class="l" d="M9.3 9.3l5.4 5.4M14.7 9.3l-5.4 5.4"/>', None),
  ('mcircle', 'Declined', 'minus.circle', '<circle class="l" cx="12" cy="12" r="8.5"/><path class="l" d="M8.5 12h7"/>', '<circle class="fs" cx="12" cy="12" r="8.5"/><path class="k" d="M8.5 12h7"/>'),
  ('pcircle', 'Add task', 'plus.circle', '<circle class="l" cx="12" cy="12" r="8.5"/><path class="l" d="M12 8.5v7M8.5 12h7"/>', '<circle class="fs" cx="12" cy="12" r="8.5"/><path class="k" d="M12 8.5v7M8.5 12h7"/>'),
  ('checklist', 'Tasks', 'checklist', '<path class="l" d="M4.5 7l1.6 1.6L9 5.6M4.5 15.5l1.6 1.6L9 14.1M12.5 7.5h7M12.5 16h7"/>', None),
  ('person', 'Person', 'person', '<circle class="l" cx="12" cy="8" r="3.8"/><path class="l" d="M4.5 20a7.5 7.5 0 0 1 15 0"/>', '<circle class="fs" cx="12" cy="8" r="3.8"/><path class="fs" d="M4.5 20a7.5 7.5 0 0 1 15 0z"/>'),
  ('desktop', 'System', 'desktopcomputer', '<rect class="l" x="3" y="4" width="18" height="12.5" rx="3.5"/><path class="l" d="M9.5 20.5h5M12 16.5v4"/>', None),
  ('hourglass', 'Working', 'hourglass', '<path class="l" d="M7 4h10M7 20h10M8 4v2.5a4 4 0 0 0 4 4 4 4 0 0 1 4 4V20M16 4v2.5a4 4 0 0 1-4 4 4 4 0 0 0-4 4V20"/>', None),
 ]),
 ('Text styles', 'Notes editor toolbar', [
  ('bold', 'Bold', 'bold', '<path class="l" d="M7.5 4.5H13a3.7 3.7 0 0 1 0 7.5H7.5zM7.5 12H14a3.8 3.8 0 0 1 0 7.5H7.5z"/>', None),
  ('italic', 'Italic', 'italic', '<path class="l" d="M10 4.5h7M7 19.5h7M14 4.5l-4 15"/>', None),
  ('underline', 'Underline', 'underline', '<path class="l" d="M7 4v6.5a5 5 0 0 0 10 0V4M5.5 20h13"/>', None),
  ('numbers', 'Numbered', 'list.number', '<path class="l" d="M4.5 6l1.5-1.2V10M4.4 14.5a1.5 1.5 0 0 1 2.9.5c0 1.2-2.9 2.3-2.9 4h3M11 7.5h9M11 17h9"/>', None),
 ]),
]

symbols, sections, strip = [], [], []
count = 0
for title, sub, items in GROUPS:
    cells = []
    for gid, label, sf, line, solid in items:
        count += 1
        symbols.append(f'<symbol id="m-{gid}" viewBox="0 0 24 24">{line}</symbol>')
        pair = f'<svg aria-hidden="true"><use href="#m-{gid}"/></svg>'
        if solid:
            symbols.append(f'<symbol id="m-{gid}-on" viewBox="0 0 24 24">{solid}</symbol>')
            pair += f'<svg class="on" aria-hidden="true"><use href="#m-{gid}-on"/></svg>'
        cells.append(f'<div class="cell"><div class="big">{pair}</div><p class="lab">{html.escape(label)}</p><p class="sf">{sf}</p></div>')
        strip.append(f'<svg aria-label="{html.escape(label)}"><use href="#m-{gid}"/></svg>')
    sections.append(f'<section><div class="sh"><h2>{title}</h2><p>{sub}</p></div><div class="grid">{"".join(cells)}</div></section>')

doc = f'''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>The rest of the Mac app in soft line</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght,SOFT,WONK@9..144,400..700,0..100,0..1&amp;family=Lexend:wght@300..700&amp;display=swap" rel="stylesheet">
<style>
body{{margin:0}}
h1,h2,p{{margin:0}}
.board{{--cell:#181818;--sw:2.4}}
.l,.r,.k,.gk,.fs{{stroke-width:var(--sw);stroke-linecap:round;stroke-linejoin:round}}
.l{{fill:none;stroke:currentColor}}.r{{fill:none;stroke:#EF373D}}.k{{fill:none;stroke:var(--cell)}}.gk{{fill:none;stroke:#14301d}}
.fs{{fill:currentColor;stroke:currentColor}}.kf{{fill:var(--cell)}}
section{{display:flex;flex-direction:column;gap:14px}}
.sh{{display:flex;align-items:baseline;gap:14px}}
.sh h2{{font-size:20px;font-weight:600;color:#f2f2f2}}.sh p{{font-size:13px;color:#8c8c8c}}
.grid{{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:10px}}
.cell{{display:flex;flex-direction:column;align-items:center;gap:4px;padding:18px 6px 14px;border-radius:16px;background:var(--cell);border:1px solid rgba(255,255,255,.05)}}
.big{{display:flex;gap:10px;height:40px;align-items:center;margin-bottom:8px;color:#a6a6a6}}
.big svg{{width:20px;height:20px;zoom:2}}
.big svg.on{{color:#f2f2f2}}
.lab{{font-size:13px;color:#e6e6e6}}.sf{{font-size:10.5px;line-height:1.35;color:#6f6f6f;letter-spacing:.01em;text-align:center;overflow-wrap:anywhere;max-width:100%}}
.chip{{display:inline-flex;align-items:center;gap:8px;padding:8px 12px;border-radius:999px;background:#1b1b1b;border:1px solid rgba(255,255,255,.07);font-size:13px;color:#cfcfcf}}
.chip b{{font-weight:600;color:#fff}}
.strip{{display:flex;flex-wrap:wrap;gap:14px 18px;padding:24px 28px;border-radius:20px}}
.strip svg{{width:20px;height:20px}}
.strip.dk{{background:#161616;color:#9c9c9c;border:1px solid rgba(255,255,255,.06);--cell:#161616}}
.strip.lt{{background:#fff;color:#5f5f5f;border:1px solid rgba(0,0,0,.06);--cell:#fff}}
.strip.sm svg{{width:15px;height:15px}}.strip.sm{{--sw:3.2}}
.cap{{font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#8c8c8c}}
.wt{{display:flex;flex-direction:column;align-items:center;gap:8px;font-size:12px;color:#9c9c9c}}
.wt svg{{width:20px;height:20px;zoom:3;color:#bdbdbd}}
</style>
</helmet>
<div class="board" style="width: 1440px; height: 2880px; box-sizing: border-box; padding: 64px; display: flex; flex-direction: column; gap: 34px; background: #111; color: #f2f2f2; font-family: Lexend, sans-serif">
<svg width="0" height="0" style="position: absolute" aria-hidden="true"><defs>
{chr(10).join(symbols)}
</defs></svg>

<div style="display: flex; justify-content: space-between; align-items: flex-end; gap: 48px">
<div style="display: flex; flex-direction: column; gap: 12px; max-width: 780px">
<p class="cap">Soft line, everywhere else</p>
<h1 style="font-family: Fraunces, serif; font-weight: 500; font-size: 52px; line-height: 1.05; font-variation-settings: 'SOFT' 100, 'WONK' 1">The rest of the Mac app</h1>
<p style="font-size: 16px; line-height: 1.55; color: #b4b4b4">{count} glyphs to replace the SF Symbols the app still uses, drawn like the dock. Every glyph rests as an outline; the ones the app shows filled get a solid version (right of each pair) with details punched out. Red stays a small accent, green means done.</p>
</div>
<div style="display: flex; gap: 28px; align-items: flex-end">
<div class="wt"><svg aria-hidden="true"><use href="#m-reminder"/></svg>Inactive</div>
<div class="wt"><svg aria-hidden="true" style="color: #fff"><use href="#m-reminder-on"/></svg>Active</div>
</div>
</div>

<div style="display: flex; flex-wrap: wrap; gap: 10px">
<span class="chip"><b>Inactive stroke 2pt</b> at display size (2.4 on the 24 grid at 20pt)</span>
<span class="chip">Round caps and joins</span>
<span class="chip">Corners 3.5 to 5.5 on the 24 grid</span>
<span class="chip">Active: solid, details knocked out</span>
<span class="chip">Accents: red #EF373D, green #5DC879</span>
</div>

{chr(10).join(sections)}

<section>
<div class="sh"><h2>At size</h2><p>20pt, then 15pt rows with the stroke kept at 2pt (3.2 on the grid)</p></div>
<div class="strip dk">{"".join(strip)}</div>
<div class="strip lt">{"".join(strip)}</div>
<div class="strip lt sm">{"".join(strip)}</div>
</section>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1440,"height":2880}}}}'>
class Component extends DCLogic {{
  renderVals() {{
    return {{}};
  }}
}}
</script>
</body>
</html>
'''
if OUT:
    open(OUT, 'w').write(doc)
    print(count, 'glyphs')
