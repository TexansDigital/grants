import { describe, it, expect } from 'vitest';
import { nextPipelineQuery } from '../web/src/pipelineQuery';

describe('the pipeline query', () => {
  it('moves to the next page when the pager asks', () => {
    // The bug: offset was set, then deleted, and Next did nothing.
    expect(new URLSearchParams(nextPipelineQuery('status=submitted', 'offset', '50')).get('offset')).toBe('50');
  });

  it('goes back to the first page when a filter changes', () => {
    const q = new URLSearchParams(nextPipelineQuery('status=submitted&offset=100', 'status', 'awarded'));
    expect(q.get('offset')).toBeNull();
    expect(q.get('status')).toBe('awarded');
  });

  it('removes a filter set to blank', () => {
    expect(nextPipelineQuery('status=submitted', 'status', '')).toBe('');
  });
});
