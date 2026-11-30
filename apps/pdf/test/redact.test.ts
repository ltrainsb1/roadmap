import { describe, expect, it } from 'vitest';
import { redactLinks } from '../src/redact.ts';

describe('redactLinks', () => {
  it('NFR observability: the print page path keeps 6 characters of the link id', () => {
    expect(redactLinks('http://caddy:8080/s/abcdefghijklmnopqrstuv/print/list')).toBe('http://caddy:8080/s/abcdef…/print/list');
  });

  it('NFR observability: API snapshot paths keep 6 characters of the link id', () => {
    expect(redactLinks('/api/snapshots/abcdefghijklmnopqrstuv/print-data?x=1')).toBe('/api/snapshots/abcdef…/print-data?x=1');
  });

  it('NFR observability: other paths pass through', () => {
    expect(redactLinks('/render')).toBe('/render');
    expect(redactLinks('/health')).toBe('/health');
  });
});
