/**
 * Where a Data health row opens.
 *
 * Organization rows opened an applications list filtered to the organization
 * -- empty for every past grantee -- and award and report rows printed a
 * short id although both have pages (found 2026-12). These pin the page each
 * kind opens, and that every kind a real check emits is either linked or
 * deliberately not.
 */
import { describe, expect, it } from 'vitest';
import { healthHref } from '../src/lib/healthLinks';
import { TODO_LINKS } from '../src/lib/todoLinks';
import type { HealthKind } from '../src/lib/dataHealth';

describe('healthHref', () => {
  it('opens an organization on its own page, not a filtered applications list', () => {
    expect(healthHref('organization', 'org-1')).toBe('/organizations/org-1');
  });

  it('opens a grant on its page', () => {
    expect(healthHref('award', 'aw-1')).toBe('/awards/aw-1');
  });

  it('opens a report obligation where To do opens it', () => {
    expect(healthHref('report_period', 'rp-1')).toBe(TODO_LINKS.report('rp-1'));
    expect(healthHref('report_period', 'rp-1')).toBe('/reporting?report=rp-1');
  });

  it('opens an application on its page', () => {
    expect(healthHref('application', 'ap-1')).toBe('/applications/ap-1');
  });

  it('gives no link for kinds with no page', () => {
    expect(healthHref('attachment', 'at-1')).toBeNull();
    expect(healthHref('system', 'REPORT_RENDER')).toBeNull();
  });

  it('encodes the id', () => {
    expect(healthHref('organization', 'a/b')).toBe('/organizations/a%2Fb');
  });

  it('links every kind that has a page in the staff router', () => {
    // The kinds with a detail route in web/src/App.tsx's parser.
    const withPages: HealthKind[] = ['organization', 'award', 'report_period', 'application'];
    for (const k of withPages) expect(healthHref(k, 'x')).not.toBeNull();
  });
});
