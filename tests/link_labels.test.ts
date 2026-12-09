import test from 'node:test';
import assert from 'node:assert/strict';
import { compactWebLinkLabel } from '../src/shared/linkLabels.ts';

test('compactWebLinkLabel rewrites verbose, generic, and shortener link labels into concise actionable names', () => {
  assert.equal(
    compactWebLinkLabel(
      'Your new brokerage document is now available. A ne',
      'https://www.wellsfargo.com',
    ),
    'Wells Fargo Docs',
  );
  assert.equal(
    compactWebLinkLabel('View in Browser', 'https://click.info15.citi.com/u/?qs=abc'),
    'Citi',
  );
  assert.equal(
    compactWebLinkLabel(
      'Start',
      'https://awslinker.us-west-2.chase.com/CL0/https:%2F%2Fchase.qualtrics.com%2Fjfe%2Fform%2FSV_123',
    ),
    'Chase Survey',
  );
  assert.equal(
    compactWebLinkLabel('c.gle', 'https://c.gle/AGSJxQxHNb6uFzBqA'),
    'Open Link',
  );
});

test('compactWebLinkLabel preserves already concise actionable labels', () => {
  assert.equal(
    compactWebLinkLabel('Acme Donor Portal', 'https://acme.donor.example.com/'),
    'Acme Donor Portal',
  );
  assert.equal(
    compactWebLinkLabel('LegalZoom', 'https://www.legalzoom.com/personal/estate-planning/'),
    'LegalZoom',
  );
  assert.equal(
    compactWebLinkLabel('Security Center', 'https://www.wellsfargoadvisors.com/disclosures/security.htm'),
    'Security Center',
  );
});
