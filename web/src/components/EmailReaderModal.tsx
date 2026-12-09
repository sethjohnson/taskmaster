import { useEffect, useMemo, useRef, useState } from 'react';
import type { TaskLink } from '../../../src/shared/types.ts';
import {
  externalLinkProps,
  rewriteHtmlLinksForExternalBrowser,
  useExternalBrowserTarget,
} from '../externalLinks.ts';

interface GmailMeta {
  id: string;
  thread_id: string;
  date: string | null;
  from: string | null;
  subject: string;
  snippet: string;
}

interface GmailDetail extends GmailMeta {
  body_text: string;
  body_html: string | null;
  extracted_links: Array<{ label: string; url: string }>;
}

interface GmailPreviewPayload {
  query: string;
  messages: GmailMeta[];
  active: GmailDetail | null;
}

interface EmailReaderModalProps {
  link: TaskLink | null;
  bearerToken: string;
  onClose: () => void;
}

export function EmailReaderModal({ link, bearerToken, onClose }: EmailReaderModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<GmailPreviewPayload | null>(null);
  const [viewMode, setViewMode] = useState<'html' | 'text'>('html');
  const [externalBrowser] = useExternalBrowserTarget();

  async function loadPreview(url: string, messageId?: string) {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ url });
      if (messageId) qs.set('message_id', messageId);
      const headers: Record<string, string> = {};
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
      const res = await fetch(`/api/gmail/preview?${qs.toString()}`, { headers });
      const text = await res.text();
      if (!res.ok) {
        const parsed = text ? (JSON.parse(text) as { error?: string }) : {};
        throw new Error(parsed.error ?? `HTTP ${res.status}`);
      }
      const data = JSON.parse(text) as GmailPreviewPayload;
      setPreview(data);
      setViewMode(data.active?.body_html ? 'html' : 'text');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (link) {
      setPreview(null);
      void loadPreview(link.url);
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [link]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    const handleClose = () => {
      dlg.returnValue = '';
      onClose();
    };
    dlg.addEventListener('close', handleClose);
    return () => dlg.removeEventListener('close', handleClose);
  }, [onClose]);

  const active = preview?.active ?? null;
  const renderedHtml = useMemo(
    () =>
      active?.body_html
        ? rewriteHtmlLinksForExternalBrowser(active.body_html, { target: externalBrowser })
        : null,
    [active?.body_html, externalBrowser],
  );

  if (!link) {
    return <dialog ref={dialogRef} closedby="any" className="email-dialog" aria-label="Email reader" />;
  }

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      className="email-dialog"
      aria-labelledby="email-reader-title"
    >
      <div className="dialog-inner email-dialog-inner">
        <div className="email-dialog-top">
          <div className="dialog-header">
            <h1 id="email-reader-title" className="dialog-title">
              {link.label || 'Email Preview'}
            </h1>
            <div style={{ display: 'flex', gap: '0.4rem', flexShrink: 0 }}>
              <a
                {...externalLinkProps(link.url, { target: externalBrowser })}
                className="btn btn-sm"
                style={{ textDecoration: 'none', whiteSpace: 'nowrap' }}
              >
                Gmail Web
              </a>
              <button type="button" className="btn btn-sm" onClick={onClose}>
                Close
              </button>
            </div>
          </div>

          {loading && <div className="banner">Loading email from Gmail (read-only)...</div>}
          {error && (
            <div className="banner danger">
              <span>{error}</span>
            </div>
          )}

          {preview && preview.messages.length > 1 && (
            <div className="link-pills">
              {preview.messages.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`chip${active?.id === m.id ? ' active' : ''}`}
                  onClick={() => void loadPreview(link.url, m.id)}
                >
                  {m.subject.slice(0, 38)}
                </button>
              ))}
            </div>
          )}

          {active && (
            <>
              <div className="email-meta">
                <div>
                  <strong>{active.subject}</strong>
                </div>
                {active.from && <div className="email-meta-line">From: {active.from}</div>}
                {active.date && <div className="email-meta-line">Date: {active.date}</div>}
              </div>

              {active.body_html && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                  <div className="segmented" role="group" aria-label="Email format">
                    <button
                      type="button"
                      className={`seg-btn${viewMode === 'html' ? ' active' : ''}`}
                      onClick={() => setViewMode('html')}
                    >
                      Rendered
                    </button>
                    <button
                      type="button"
                      className={`seg-btn${viewMode === 'text' ? ' active' : ''}`}
                      onClick={() => setViewMode('text')}
                    >
                      Plain Text
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {active &&
          (viewMode === 'html' && renderedHtml ? (
            <iframe
              className="email-html-frame"
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              srcDoc={renderedHtml}
              title={active.subject}
            />
          ) : (
            <div className="email-text-scroll">
              {active.extracted_links.length > 0 && (
                <div>
                  <div className="section-header">
                    <h2 className="section-title">
                      Links Inside Email ({active.extracted_links.length})
                    </h2>
                  </div>
                  <div className="link-pills">
                    {active.extracted_links.map((el, idx) => (
                      <a
                        key={`${el.url}-${idx}`}
                        {...externalLinkProps(el.url, { target: externalBrowser })}
                        className="link-pill"
                      >
                        {el.label}
                      </a>
                    ))}
                  </div>
                </div>
              )}
              <pre className="email-body">{active.body_text || active.snippet || '(empty message body)'}</pre>
            </div>
          ))}

        {!loading && !error && preview && !active && (
          <div className="email-text-scroll">
            <div className="empty-state">
              No matching message found for query <code>{preview.query}</code>. Use Gmail Web above.
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
