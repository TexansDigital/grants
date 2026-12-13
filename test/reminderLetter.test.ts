/**
 * The reminder letter as a phone shows it.
 *
 * Written 2026-12 after a mobile review rendered the letter for the first
 * time and found: the button wrapped across two lines and sat at the bottom
 * of the first screen; the heading and the subject counted different things;
 * and "March 31, 2026. Overdue." did not say what March 31 was. While moving
 * the button, the first version drew it TWICE when it was placed after the
 * last block -- so that is pinned here too.
 */
import { describe, it, expect } from 'vitest';
import { REPORT_REMINDER, type ReminderLine } from '../src/lib/emailTemplates';

const line = (over: Partial<ReminderLine>): ReminderLine => ({
  label: 'Final report',
  programName: 'Inspire Change',
  dueDisplay: 'January 15, 2027',
  daysUntilDue: 33,
  ...over,
});

const render = (lines: ReminderLine[], note: string | null = null) =>
  REPORT_REMINDER.render({
    organizationName: 'Invented Harbour Trust',
    lines,
    portalUrl: 'https://apply.example.org/reports',
    supportEmail: 'grants@example.org',
    note,
  });

const buttons = (html: string) => (html.match(/Open the reporting page<\/a>/g) ?? []).length;

describe('the reminder letter', () => {
  it('says what a date is, for a late report and a coming one', () => {
    const r = render([
      line({ label: 'Interim report', dueDisplay: 'March 31, 2026', daysUntilDue: -257 }),
      line({}),
    ]);
    expect(r.text).toContain('Was due March 31, 2026.');
    expect(r.text).toContain('Due January 15, 2027 (in 33 days).');
    expect(r.html).toContain('Was due March 31, 2026.');
    expect(r.text).not.toContain('Overdue.');
  });

  it('counts the late reports in both the subject and the heading', () => {
    const r = render([line({ daysUntilDue: -3 }), line({ label: 'Interim report' })]);
    expect(r.subject).toBe('A grant report is overdue');
    expect(r.html).toContain('>A grant report is overdue</h1>');

    const two = render([line({ daysUntilDue: -3 }), line({ label: 'Interim', daysUntilDue: -1 })]);
    expect(two.subject).toBe('2 grant reports are overdue');
  });

  it('draws the button once, straight after the reports, with and without a note', () => {
    for (const note of [null, 'If the date is a problem, reply and we will move it.']) {
      const r = render([line({})], note);
      expect(buttons(r.html)).toBe(1);
      // After the list of reports, and before the sign-in explanation.
      const button = r.html.indexOf('Open the reporting page</a>');
      expect(button).toBeGreaterThan(r.html.indexOf('Final report'));
      expect(button).toBeLessThan(r.html.indexOf('the address this email was sent to'));
      if (note) expect(button).toBeGreaterThan(r.html.indexOf(note));
    }
  });

  it('is a full-width button that does not shout', () => {
    const r = render([line({})]);
    // Just the button element: the footer stamp is uppercase on purpose.
    const end = r.html.indexOf('Open the reporting page</a>');
    const a = r.html.slice(r.html.lastIndexOf('<a ', end), end);
    expect(a).toContain('display:block');
    expect(a).not.toContain('text-transform:uppercase');
  });

  it('tells a forwarded copy which address works', () => {
    expect(render([line({})]).text).toContain('the address this email was sent to');
  });
});
