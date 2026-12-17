import { describe, expect, it } from 'vitest';
import { scrubHtml, textToHtml } from './email.service.js';
import { isPrivateAddress, resolveMailHost } from './mail-host.js';

describe('mail server address guard', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.5',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    'fd00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
  ])('refuses %s', (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });
  it.each(['8.8.8.8', '2a02:4780::1', '185.224.137.1'])('accepts %s', (ip) => {
    expect(isPrivateAddress(ip)).toBe(false);
  });
  it('refuses names that resolve to this machine unless allowed for tests', async () => {
    await expect(resolveMailHost('localhost', false)).rejects.toThrow(/private address/);
    await expect(resolveMailHost('localhost', true)).resolves.toMatch(/^(127\.0\.0\.1|::1)$/);
  });
});

describe('message HTML', () => {
  it('turns typed text into HTML without letting it become markup', () => {
    expect(textToHtml('<img src=x onerror=alert(1)>\nhi')).toContain(
      '&lt;img src=x onerror=alert(1)&gt;\nhi',
    );
  });
  it('takes out scripts, base and refresh from received mail', () => {
    const out = scrubHtml(
      '<p>a</p><script>alert(1)</script><base href="https://x"><META HTTP-EQUIV="refresh" content="0;url=https://x">',
    );
    expect(out).toBe('<p>a</p>');
  });
});
