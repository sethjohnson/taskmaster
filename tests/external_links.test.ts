import assert from 'node:assert/strict';
import test from 'node:test';
import {
  externalLinkProps,
  isIosStandalone,
  rewriteHtmlLinksForExternalBrowser,
  toExternalBrowserUrl,
} from '../web/src/externalLinks.ts';

test('isIosStandalone detects iPhone/iPad standalone mode and ignores desktop or non-standalone', () => {
  assert.equal(
    isIosStandalone(
      { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X)', standalone: true },
      undefined,
    ),
    true,
  );
  assert.equal(
    isIosStandalone(
      { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 },
      { matchMedia: (q) => ({ matches: q === '(display-mode: standalone)' }) },
    ),
    true,
  );
  assert.equal(
    isIosStandalone(
      { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X)', standalone: false },
      { matchMedia: () => ({ matches: false }) },
    ),
    false,
  );
  assert.equal(
    isIosStandalone(
      { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/135.0.0.0', platform: 'Linux x86_64' },
      { matchMedia: () => ({ matches: true }) },
    ),
    false,
  );
});

test('toExternalBrowserUrl rewrites http/https links for each iOS browser target in standalone mode', () => {
  const httpsUrl = 'https://example.com/path?a=1&b=2#top';
  const httpUrl = 'http://example.com/test';

  assert.equal(
    toExternalBrowserUrl(httpsUrl, { iosStandalone: true, target: 'chrome' }),
    'googlechromes://example.com/path?a=1&b=2#top',
  );
  assert.equal(
    toExternalBrowserUrl(httpUrl, { iosStandalone: true, target: 'chrome' }),
    'googlechrome://example.com/test',
  );
  assert.equal(
    toExternalBrowserUrl(httpsUrl, { iosStandalone: true, target: 'safari' }),
    'x-safari-https://example.com/path?a=1&b=2#top',
  );
  assert.equal(
    toExternalBrowserUrl(httpUrl, { iosStandalone: true, target: 'safari' }),
    'x-safari-http://example.com/test',
  );
  assert.equal(
    toExternalBrowserUrl(httpsUrl, { iosStandalone: true, target: 'firefox' }),
    `firefox://open-url?url=${encodeURIComponent(httpsUrl)}`,
  );
  assert.equal(
    toExternalBrowserUrl(httpsUrl, { iosStandalone: true, target: 'brave' }),
    `brave://open-url?url=${encodeURIComponent(httpsUrl)}`,
  );
  assert.equal(
    toExternalBrowserUrl(httpsUrl, { iosStandalone: true, target: 'in_app' }),
    httpsUrl,
  );
});

test('toExternalBrowserUrl opens Discord links in the Discord app on iOS standalone and leaves non-standalone/non-http unchanged', () => {
  assert.equal(
    toExternalBrowserUrl('https://example.com', { iosStandalone: false, target: 'chrome' }),
    'https://example.com',
  );
  assert.equal(
    toExternalBrowserUrl('https://discord.com/channels/123/456', { iosStandalone: true, target: 'chrome' }),
    'discord://discord.com/channels/123/456',
  );
  assert.equal(
    toExternalBrowserUrl('https://www.google.com/maps/search/?api=1&query=Capitol%20Hill%20Food%20Hall%20SEA', {
      iosStandalone: true,
      target: 'chrome',
    }),
    'comgooglemaps://?q=Capitol%20Hill%20Food%20Hall%20SEA',
  );
  assert.equal(
    toExternalBrowserUrl('https://www.google.com/maps/search/?api=1&query=Capitol%20Hill%20Food%20Hall%20SEA', {
      iosStandalone: false,
      target: 'chrome',
    }),
    'https://www.google.com/maps/search/?api=1&query=Capitol%20Hill%20Food%20Hall%20SEA',
  );
  assert.equal(
    toExternalBrowserUrl('https://ptb.discord.com/channels/123/456', { iosStandalone: true, target: 'in_app' }),
    'discord://discord.com/channels/123/456',
  );
  assert.equal(
    toExternalBrowserUrl('https://discord.com/channels/123/456', { iosStandalone: false, target: 'chrome' }),
    'https://discord.com/channels/123/456',
  );
  assert.equal(
    toExternalBrowserUrl('discord://discord.com/channels/123/456', { iosStandalone: true, target: 'chrome' }),
    'discord://discord.com/channels/123/456',
  );
  assert.equal(
    toExternalBrowserUrl('mailto:test@example.com', { iosStandalone: true, target: 'chrome' }),
    'mailto:test@example.com',
  );
});

test('externalLinkProps omits target=_blank when rewritten to a custom scheme and keeps it otherwise', () => {
  assert.deepEqual(
    externalLinkProps('https://example.com', { iosStandalone: true, target: 'chrome' }),
    { href: 'googlechromes://example.com' },
  );
  assert.deepEqual(
    externalLinkProps('https://discord.com/channels/123/456', { iosStandalone: true, target: 'chrome' }),
    { href: 'discord://discord.com/channels/123/456' },
  );
  assert.deepEqual(
    externalLinkProps('https://example.com', { iosStandalone: false, target: 'chrome' }),
    { href: 'https://example.com', target: '_blank', rel: 'noreferrer' },
  );
  assert.deepEqual(
    externalLinkProps('https://example.com', { iosStandalone: true, target: 'in_app' }),
    { href: 'https://example.com', target: '_blank', rel: 'noreferrer' },
  );
  assert.deepEqual(
    externalLinkProps('mailto:support@example.org', { iosStandalone: false, target: 'chrome' }),
    { href: 'mailto:support@example.org' },
  );
});

test('rewriteHtmlLinksForExternalBrowser rewrites anchor hrefs in email HTML while preserving entities and non-anchor URLs', () => {
  const html =
    '<p><a href="https://example.com/view?x=1&amp;y=2">Open</a> ' +
    '<a href="https://discord.com/channels/1/2">Thread</a> ' +
    '<a href="mailto:hi@example.com">Mail</a> ' +
    '<img src="https://example.com/logo.png"></p>';

  const chromeHtml = rewriteHtmlLinksForExternalBrowser(html, { iosStandalone: true, target: 'chrome' });
  assert.match(chromeHtml, /href="googlechromes:\/\/example\.com\/view\?x=1&amp;y=2"/);
  assert.match(chromeHtml, /href="discord:\/\/discord\.com\/channels\/1\/2"/);
  assert.match(chromeHtml, /href="mailto:hi@example\.com"/);
  assert.match(chromeHtml, /src="https:\/\/example\.com\/logo\.png"/);

  const firefoxHtml = rewriteHtmlLinksForExternalBrowser(html, { iosStandalone: true, target: 'firefox' });
  assert.match(
    firefoxHtml,
    new RegExp(`href="firefox://open-url\\?url=${encodeURIComponent('https://example.com/view?x=1&y=2').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`),
  );

  assert.equal(
    rewriteHtmlLinksForExternalBrowser(html, { iosStandalone: false, target: 'chrome' }),
    html,
  );
});
