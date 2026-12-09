import { useEffect, useMemo, useRef, useState } from 'react';
import type { TaskLink, TaskView } from '../../../src/shared/types.ts';
import { externalLinkProps, isIosStandalone, toDiscordAppUrl } from '../externalLinks.ts';
import type {
  DiscordSessionOption,
  DiscordSessionsPayload,
  SyncEngine,
} from '../sync/engine.ts';

interface DiscordModalProps {
  task: TaskView | null;
  engine: SyncEngine;
  initialTab?: 'new' | 'auto';
  onClose: () => void;
}

export function isDiscordLink(link: TaskLink): boolean {
  return link.kind === 'discord' || /discord(?:app)?\.com\/channels\//i.test(link.url);
}

export { toDiscordAppUrl };

function formatRelTime(ms: number): string {
  if (!ms) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
}

export function DiscordModal({ task, engine, initialTab = 'auto', onClose }: DiscordModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<'new' | 'existing'>('new');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<DiscordSessionsPayload | null>(null);

  const [title, setTitle] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [profile, setProfile] = useState('');
  const [prompt, setPrompt] = useState('');
  const [sendBrief, setSendBrief] = useState(true);
  const [search, setSearch] = useState('');
  const [readyThreadUrl, setReadyThreadUrl] = useState<string | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (task) {
      setError(null);
      setReadyThreadUrl(null);
      setPrompt('');
      setSendBrief(true);
      setSearch('');
      setTitle(`#${task.num} ${task.title}`.slice(0, 92));
      if (initialTab === 'new') {
        setTab('new');
      }
      setLoading(true);
      void engine
        .getDiscordSessions(task.id)
        .then((res) => {
          setData(res);
          setWorkspace(res.suggestedWorkspace);
          setProfile(res.suggestedProfile || res.defaultProfile || 'code');
          if (initialTab === 'new') {
            setTab('new');
          } else {
            const hasStrongMatch = res.sessions.some((s) => s.matchScore >= 40);
            setTab(hasStrongMatch ? 'existing' : 'new');
          }
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => setLoading(false));
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [task, engine, initialTab]);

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

  const linkedDiscord = useMemo(
    () => (task ? task.links.filter(isDiscordLink) : []),
    [task],
  );

  const filteredSessions = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    if (!q) return data.sessions;
    return data.sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.project.toLowerCase().includes(q) ||
        s.agentLabel.toLowerCase().includes(q) ||
        s.sessionId.toLowerCase().startsWith(q),
    );
  }, [data, search]);

  if (!task) {
    return (
      <dialog
        ref={dialogRef}
        closedby="any"
        className="sheet-dialog"
        aria-label="Discord conversation"
      />
    );
  }

  async function handleStartNew(e: React.FormEvent) {
    e.preventDefault();
    if (!task) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await engine.startDiscordConversation(task.id, {
        title: title.trim() || undefined,
        workspace: workspace || undefined,
        profile: profile || undefined,
        prompt: prompt.trim() || undefined,
        send_brief: sendBrief,
      });
      setReadyThreadUrl(res.threadUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLinkSession(session: DiscordSessionOption) {
    if (!task) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await engine.linkDiscordSession(task.id, {
        session_id: session.sessionId,
        thread_id: session.existingThreadId ?? undefined,
        thread_url: session.threadUrl ?? undefined,
      });
      setReadyThreadUrl(res.threadUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUnlink(url: string) {
    if (!task) return;
    setError(null);
    try {
      await engine.unlinkDiscordLink(task.id, url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      className="sheet-dialog"
      aria-labelledby="discord-modal-title"
    >
      <div className="dialog-inner">
        <div className="dialog-header">
          <div>
            <h1 id="discord-modal-title" className="dialog-title">
              Discord Conversation
            </h1>
            <div className="badge" style={{ marginBlockStart: '0.25rem' }}>
              #{task.num} · {task.title.slice(0, 48)}
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        {readyThreadUrl && (
          <div className="discord-ready-banner">
            <div>
              <strong>Thread ready and linked</strong>
              <div className="banner-sub">Tap to jump straight into Discord.</div>
            </div>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              <a
                {...externalLinkProps(readyThreadUrl)}
                className="btn btn-discord"
                onClick={onClose}
              >
                Open in Discord ↗
              </a>
              {!isIosStandalone() && (
                <a
                  href={toDiscordAppUrl(readyThreadUrl)}
                  className="btn btn-sm"
                  title="Direct discord:// URI scheme"
                >
                  App URI
                </a>
              )}
            </div>
          </div>
        )}

        {linkedDiscord.length > 0 && (
          <div className="discord-linked-box">
            <div className="section-title" style={{ marginBlockEnd: '0.4rem' }}>
              Linked Discord Thread{linkedDiscord.length > 1 ? 's' : ''}
            </div>
            <div className="discord-linked-list">
              {linkedDiscord.map((l) => (
                <div key={l.url} className="discord-linked-item">
                  <a
                    {...externalLinkProps(l.url)}
                    className="btn btn-discord"
                    style={{ flex: '1 1 auto', justifyContent: 'center' }}
                  >
                    {l.label === 'Discord Thread' ? 'Open in Discord' : l.label} ↗
                  </a>
                  {!isIosStandalone() && (
                    <a
                      href={toDiscordAppUrl(l.url)}
                      className="btn btn-sm"
                      title="Force discord:// app scheme"
                    >
                      App
                    </a>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => void handleUnlink(l.url)}
                  >
                    Unlink
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {error && (
          <div className="banner" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
            {error}
          </div>
        )}

        <div className="scope-segmented" style={{ alignSelf: 'stretch' }}>
          <button
            type="button"
            className={tab === 'new' ? 'active' : ''}
            style={{ flex: 1 }}
            onClick={() => setTab('new')}
          >
            Start New Thread
          </button>
          <button
            type="button"
            className={tab === 'existing' ? 'active' : ''}
            style={{ flex: 1 }}
            onClick={() => setTab('existing')}
          >
            Link Existing ({data?.sessions.length ?? 0})
          </button>
        </div>

        {loading && <div className="banner">Loading Discord threads &amp; profiles…</div>}

        {tab === 'new' ? (
          <form onSubmit={handleStartNew} style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
            <div className="field">
              <label htmlFor="discord-thread-title">Thread Title</label>
              <input
                id="discord-thread-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={`#${task.num} ${task.title}`}
              />
            </div>

            <div className="field-grid">
              <div className="field">
                <label htmlFor="discord-workspace">Workspace</label>
                <select
                  id="discord-workspace"
                  value={workspace}
                  onChange={(e) => setWorkspace(e.target.value)}
                >
                  {(data?.workspaces ?? []).map((w) => (
                    <option key={w.path} value={w.path}>
                      {w.label}
                    </option>
                  ))}
                  {!data && <option value={workspace}>{workspace || '~ (home)'}</option>}
                </select>
              </div>

              <div className="field">
                <label htmlFor="discord-profile">Agent Profile</label>
                <select
                  id="discord-profile"
                  value={profile}
                  onChange={(e) => setProfile(e.target.value)}
                >
                  {(data?.profiles ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.shortLabel} ({p.id})
                    </option>
                  ))}
                  {!data && <option value="code">Code</option>}
                </select>
              </div>
            </div>

            <div className="field">
              <label htmlFor="discord-prompt">Opening note / focus (optional)</label>
              <textarea
                id="discord-prompt"
                rows={2}
                placeholder="Optional instruction or question to kick off the thread…"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.84rem' }}>
              <input
                type="checkbox"
                checked={sendBrief}
                onChange={(e) => setSendBrief(e.target.checked)}
              />
              Send task notes, checklist, and links to agent immediately
            </label>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button
                type="submit"
                className="btn btn-discord"
                disabled={submitting || loading}
              >
                {submitting ? 'Creating Discord Thread…' : 'Start Discord Conversation'}
              </button>
            </div>
          </form>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            <input
              type="search"
              className="search-input"
              placeholder="Search conversations by title, project, or ID…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="discord-session-list">
              {filteredSessions.length === 0 ? (
                <div className="empty-state">No matching conversations found.</div>
              ) : (
                filteredSessions.map((s) => (
                  <div key={s.sessionId} className="discord-session-item">
                    <div className="discord-session-meta">
                      <div className="discord-session-title">{s.title}</div>
                      <div className="discord-session-sub">
                        {s.existingThreadId ? (
                          <span className="discord-live-badge">Open in Discord</span>
                        ) : (
                          <span className="badge">Resume to Discord</span>
                        )}{' '}
                        · {s.agentLabel} · {s.project} · {formatRelTime(s.updatedMs)}
                      </div>
                    </div>
                    {s.threadUrl ? (
                      <a
                        {...externalLinkProps(s.threadUrl)}
                        className="btn btn-discord btn-sm"
                        onClick={() => void handleLinkSession(s)}
                      >
                        Link &amp; Open ↗
                      </a>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={submitting}
                        onClick={() => void handleLinkSession(s)}
                      >
                        {submitting ? 'Opening…' : 'Open & Link'}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
