const KNOWN_BRANDS: Record<string, string> = {
  wellsfargo: 'Wells Fargo',
  wellsfargoadvisors: 'Wells Fargo',
  citi: 'Citi',
  chase: 'Chase',
  qualtrics: 'Survey',
  legalzoom: 'LegalZoom',
  alaskaair: 'Alaska Air',
  delta: 'Delta',
  jetblue: 'JetBlue',
  avis: 'Avis',
  walgreens: 'Walgreens',
  github: 'GitHub',
  google: 'Google',
  apple: 'Apple',
  amazon: 'Amazon',
  stripe: 'Stripe',
  paypal: 'PayPal',
  fidelity: 'Fidelity',
  schwab: 'Schwab',
  vanguard: 'Vanguard',
};

const SHORTENER_HOSTS = new Set([
  'c.gle',
  'bit.ly',
  't.co',
  'tinyurl.com',
  'ow.ly',
  'lnkd.in',
  'goo.gl',
]);

const GENERIC_OR_BOILERPLATE_LABEL =
  /^(?:source|reference|link|open link|url|click here|tap here|here|more info|learn more|read more|view in browser|view online|open in browser|start|continue|go|view|open|see details|details)$/i;

const SENTENCE_LIKE_LABEL =
  /[.!?]\s+\S|^(?:your new|a new|we have|thank you|this is|please|click to|tap to|view your|access your|review your)\b/i;

const IGNORED_SUBDOMAINS = new Set([
  'www',
  'www1',
  'www2',
  'm',
  'my',
  'app',
  'care',
  'click',
  'email',
  'mail',
  'links',
  'link',
  'go',
  'track',
  'myaccount',
  'account',
  'portal',
  'awslinker',
  'us-west-2',
  'us-east-1',
]);

function unwrapTargetUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  const embedded = trimmed.slice(1).match(/https?(?::|%3A)(?:\/\/|%2F%2F)[^\s"'<>]+/i);
  if (embedded) {
    const inner = embedded[0];
    try {
      const decoded = /%2f|%3a/i.test(inner) ? decodeURIComponent(inner) : inner;
      return new URL(decoded);
    } catch {
      // fall through to outer URL
    }
  }
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

function titleCaseToken(token: string): string {
  return token
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function extractBrand(hostname: string): { brand: string; isShortener: boolean } {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  if (SHORTENER_HOSTS.has(host)) {
    return { brand: '', isShortener: true };
  }

  const parts = host.split('.').filter(Boolean);
  if (parts.length < 2) {
    return { brand: KNOWN_BRANDS[host] ?? titleCaseToken(host), isShortener: false };
  }

  // Prefer any known brand token in the host (handles subdomains like lyrahealth.qualtrics.com)
  const domainParts = parts.slice(0, -1);
  for (const part of domainParts) {
    if (KNOWN_BRANDS[part]) {
      return { brand: KNOWN_BRANDS[part], isShortener: false };
    }
  }

  // Otherwise use the registrable second-level domain, skipping boilerplate prefixes
  const sld = domainParts[domainParts.length - 1];
  if (sld && !IGNORED_SUBDOMAINS.has(sld) && !/^info\d*$/i.test(sld)) {
    return { brand: titleCaseToken(sld), isShortener: false };
  }

  return { brand: '', isShortener: false };
}

function extractActionNoun(url: URL, rawLabel: string): string {
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  if (host.includes('qualtrics') || /\/(?:survey|feedback|questionnaire)\b/.test(path)) {
    return 'Survey';
  }
  if (/\/(?:login|signin|sign-in|auth)\b/.test(path)) return 'Login';
  if (/\/(?:donor|donate)\b/.test(path)) return 'Donor Portal';
  if (/\/portal\b/.test(path)) return 'Portal';
  if (/\/(?:bill|billing|pay|payment|invoice)\b/.test(path)) return 'Billing';
  if (/\/(?:doc|docs|document|statement|notice|disclosure)\b/.test(path) || /\b(?:document|statement)\b/i.test(rawLabel)) {
    return 'Docs';
  }
  if (/\/(?:account|profile|settings)\b/.test(path)) return 'Account';
  if (/\/check-?in\b/.test(path)) return 'Check-in';
  return '';
}

export function compactWebLinkLabel(rawLabel: string, rawUrl: string): string {
  const cleaned = rawLabel.trim().replace(/\s+/g, ' ');
  const wordCount = cleaned ? cleaned.split(' ').length : 0;
  const looksVerboseOrUnclear =
    !cleaned ||
    SHORTENER_HOSTS.has(cleaned.toLowerCase()) ||
    /^https?:\/\//i.test(cleaned) ||
    GENERIC_OR_BOILERPLATE_LABEL.test(cleaned) ||
    SENTENCE_LIKE_LABEL.test(cleaned) ||
    (cleaned.length > 28 && wordCount >= 5);

  if (!looksVerboseOrUnclear) {
    return cleaned;
  }

  const targetUrl = unwrapTargetUrl(rawUrl);
  if (!targetUrl) {
    return cleaned ? cleaned.slice(0, 26) : 'Open Link';
  }

  const { brand, isShortener } = extractBrand(targetUrl.hostname);
  const action = extractActionNoun(targetUrl, cleaned);

  if (brand && action && !brand.toLowerCase().includes(action.toLowerCase())) {
    return `${brand} ${action}`;
  }
  if (brand) return brand;
  if (action) return action;
  if (isShortener) return 'Open Link';
  return 'Open Link';
}
