import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  extractLinksFromMessage,
  fetchGmailPreview,
  parseGmailUrlToQuery,
} from '../src/adapters/gmail.ts';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { createApp } from '../src/server/app.ts';

test('parseGmailUrlToQuery decodes rfc822msgid and search hashes cleanly', () => {
  const url =
    'https://mail.google.com/mail/#search/rfc822msgid%3AC4.56.08657%40i-066f.sparkpost';
  assert.equal(parseGmailUrlToQuery(url), 'rfc822msgid:C4.56.08657@i-066f.sparkpost');
});

test('extractLinksFromMessage pulls non-image action links from HTML and text', () => {
  const html =
    '<p>Fix card: <a href="https://www.chewy.com/autoship/fix?t=1">Update Payment</a></p><img src="https://track.example.com/pixel.png">';
  const links = extractLinksFromMessage('Fallback https://chewy.com/help', html);
  assert.equal(links.length, 1);
  assert.equal(links[0].label, 'Update Payment');
  assert.equal(links[0].url, 'https://www.chewy.com/autoship/fix?t=1');
});

test('fetchGmailPreview strips raw HTML placed inside text/plain and sanitizes body_html', async () => {
  const fakeGmail = {
    searchMessages: async () => ({
      messages: [
        {
          id: 'm2',
          thread_id: 't2',
          date: 'Sat, 21 Nov 2026 07:08:39 +0000',
          from: 'Chewy <service@chewy.com>',
          subject: 'Update Autoship',
          snippet: 'Payment alert',
        },
      ],
    }),
    getMessage: async () => ({
      id: 'm2',
      thread_id: 't2',
      date: 'Sat, 21 Nov 2026 07:08:39 +0000',
      from: 'Chewy <service@chewy.com>',
      subject: 'Update Autoship',
      snippet: 'Payment alert',
      body_text:
        '<!DOCTYPE html><html><head><title>Chewy</title></head><body><p>Please update card.</p><a href="https://chewy.com/fix">Update Card</a></body></html>',
      body_html:
        '<html><head><script>alert(1)</script></head><body onclick="evil()"><p>Please update card.</p><a href="https://chewy.com/fix">Update Card</a></body></html>',
    }),
  };

  const res = await fetchGmailPreview({ query: 'from:chewy.com' }, fakeGmail);
  assert.ok(res.active);
  assert.doesNotMatch(res.active.body_text, /<!DOCTYPE|<html/i);
  assert.match(res.active.body_text, /Please update card/);
  assert.ok(res.active.body_html);
  assert.doesNotMatch(res.active.body_html, /<script|onclick/i);
  assert.match(res.active.body_html, /<base target="_blank"/);
  assert.equal(res.active.extracted_links[0].label, 'Update Card');
});

test('GET /api/gmail/preview fetches message body and extracted links with auth', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-gmail-test-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  const { token } = store.createAuthToken('test', 'human', ['read', 'write']);

  const fakeGmail = {
    searchMessages: async () => ({
      messages: [
        {
          id: 'm1',
          thread_id: 't1',
          date: 'Mon, 1 Dec 2026 08:00:00 -0800',
          from: 'Chewy <auto@chewy.com>',
          subject: 'Action Required: Update Payment',
          snippet: 'Please update your card',
        },
      ],
    }),
    getMessage: async () => ({
      id: 'm1',
      thread_id: 't1',
      date: 'Mon, 1 Dec 2026 08:00:00 -0800',
      from: 'Chewy <auto@chewy.com>',
      subject: 'Action Required: Update Payment',
      snippet: 'Please update your card',
      body_text: 'Please update your card for Autoship.',
      body_html: '<a href="https://www.chewy.com/app/autoship">1-Click Fix</a>',
    }),
  };

  const { server, sse } = createApp({ store, gmailReader: fakeGmail });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  try {
    const targetUrl = encodeURIComponent(
      'https://mail.google.com/mail/#search/rfc822msgid%3Aabc%40chewy.com',
    );
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/gmail/preview?url=${targetUrl}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      query: string;
      active: { subject: string; extracted_links: Array<{ label: string; url: string }> };
    };
    assert.equal(body.query, 'rfc822msgid:abc@chewy.com');
    assert.equal(body.active.subject, 'Action Required: Update Payment');
    assert.equal(body.active.extracted_links[0].label, '1-Click Fix');

    const direct = await fetchGmailPreview({ url: 'from:usps.com' }, fakeGmail);
    assert.equal(direct.active?.id, 'm1');
  } finally {
    sse.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
