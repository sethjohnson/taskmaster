import { Fragment } from 'react';
import { compactWebLinkLabel } from '../../../src/shared/linkLabels.ts';
import { splitStepLabelWithLinks } from '../../../src/shared/stepLinks.ts';
import type { TaskLink } from '../../../src/shared/types.ts';
import { externalLinkProps, useExternalBrowserTarget } from '../externalLinks.ts';
import { isDiscordLink } from './DiscordModal.tsx';

interface StepLinkChipProps {
  link: TaskLink;
  displayText?: string;
  inline?: boolean;
  onOpenEmail: (link: TaskLink) => void;
}

interface StepLinkPillsProps {
  links?: TaskLink[];
  onOpenEmail: (link: TaskLink) => void;
  className?: string;
}

interface StepRichLabelProps {
  label: string;
  links?: TaskLink[];
  onOpenEmail: (link: TaskLink) => void;
  className?: string;
}

function compactGithubLabel(label: string): string {
  const trimmed = label.trim();
  const match = trimmed.match(/#(\d+)$/);
  return match ? `#${match[1]}` : trimmed;
}

export function StepLinkChip({
  link,
  displayText,
  inline = false,
  onOpenEmail,
}: StepLinkChipProps) {
  const [externalBrowser] = useExternalBrowserTarget();
  const baseClass = inline ? 'link-pill step-link-pill inline-chip' : 'link-pill step-link-pill';

  const isGmail = link.kind === 'gmail' || link.url.includes('mail.google.com');
  if (isGmail) {
    const label = (displayText ?? link.label).trim() || 'Gmail';
    return (
      <button
        type="button"
        className={`${baseClass} gmail`}
        aria-label={link.label || label}
        title={link.label || label}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onOpenEmail(link);
        }}
      >
        <svg className="link-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <path d="M4 7l8 6 8-6" />
        </svg>
        <span className="link-pill-text">{label}</span>
      </button>
    );
  }

  const isMailto = link.kind === 'mailto' || /^mailto:/i.test(link.url);
  if (isMailto) {
    const fallback = link.url.replace(/^mailto:/i, '').split('?')[0] || 'Send Email';
    const label = (displayText ?? link.label).trim() || fallback;
    return (
      <a
        {...externalLinkProps(link.url, { target: externalBrowser })}
        className={`${baseClass} mailto`}
        aria-label={link.label || label}
        title={link.label || label}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <svg className="link-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M21 5L2 12.5l7 2.5 2.5 7L21 5z" />
          <path d="M9 15l12-10" />
        </svg>
        <span className="link-pill-text">{label}</span>
      </a>
    );
  }

  if (isDiscordLink(link)) {
    const label = (displayText ?? link.label).trim() || 'Discord';
    return (
      <a
        {...externalLinkProps(link.url, { target: externalBrowser })}
        className={`${baseClass} discord`}
        aria-label={link.label || label}
        title={link.label || label}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <svg className="link-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H9.5L5 20v-4.2A2.5 2.5 0 0 1 4 13.5v-8A2.5 2.5 0 0 1 6.5 3z" />
        </svg>
        <span className="link-pill-text">{label}</span>
      </a>
    );
  }

  if (link.kind === 'github' || /github\.com\//i.test(link.url)) {
    const label = displayText?.trim() || compactGithubLabel(link.label || 'GitHub');
    return (
      <a
        {...externalLinkProps(link.url, { target: externalBrowser })}
        className={`${baseClass} github`}
        aria-label={link.label || label}
        title={link.label || label}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <svg className="link-pill-icon fill" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 0.5a7.5 7.5 0 0 0-2.37 14.62c.38.07.52-.16.52-.36v-1.3c-2.1.46-2.55-.89-2.55-.89-.34-.88-.84-1.11-.84-1.11-.69-.47.05-.46.05-.46.76.05 1.16.78 1.16.78.68 1.16 1.77.82 2.2.63.07-.49.26-.82.48-1.01-1.68-.19-3.44-.84-3.44-3.73 0-.82.3-1.5.78-2.02-.08-.19-.34-.96.07-2 0 0 .64-.2 2.08.78a7.2 7.2 0 0 1 3.78 0c1.44-.98 2.08-.78 2.08-.78.41 1.04.15 1.81.07 2 .49.52.78 1.2.78 2.02 0 2.9-1.77 3.54-3.45 3.72.27.23.51.7.51 1.41v2.09c0 .2.14.43.52.36A7.5 7.5 0 0 0 8 0.5z" />
        </svg>
        <span className="link-pill-text">{label}</span>
      </a>
    );
  }

  if (link.kind === 'file') {
    const label = (displayText ?? link.label).trim() || 'File';
    return (
      <a
        {...externalLinkProps(link.url, { target: externalBrowser })}
        className={baseClass}
        aria-label={link.label || label}
        title={link.label || label}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <svg className="link-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 3h8l4 4v14H6z" />
          <path d="M14 3v4h4" />
        </svg>
        <span className="link-pill-text">{label}</span>
      </a>
    );
  }

  const rawDisplay = displayText?.trim();
  const displayLabel =
    rawDisplay && !/^https?:\/\//i.test(rawDisplay)
      ? rawDisplay
      : compactWebLinkLabel(link.label, link.url);
  return (
    <a
      {...externalLinkProps(link.url, { target: externalBrowser })}
      className={baseClass}
      aria-label={displayLabel}
      title={link.label !== displayLabel ? `${displayLabel} — ${link.label}` : link.label}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <span className="link-pill-text">{displayLabel}</span>
      <svg className="link-pill-icon step-link-ext" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M14 4h6v6" />
        <path d="M10 14L20 4" />
        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      </svg>
    </a>
  );
}

export function StepLinkPills({ links, onOpenEmail, className }: StepLinkPillsProps) {
  if (!links || links.length === 0) return null;

  return (
    <div
      className={className ? `step-link-pills ${className}` : 'step-link-pills'}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {links.map((link, idx) => (
        <StepLinkChip key={`${link.url}-${idx}`} link={link} onOpenEmail={onOpenEmail} />
      ))}
    </div>
  );
}

export function StepRichLabel({ label, links, onOpenEmail, className }: StepRichLabelProps) {
  const { segments, trailingLinks } = splitStepLabelWithLinks(label, links);

  return (
    <span className={className}>
      {segments.map((seg, idx) =>
        seg.type === 'text' ? (
          <span key={`t-${idx}`} className="step-text-run">
            {seg.text}
          </span>
        ) : (
          <StepLinkChip
            key={`l-${seg.link.url}-${idx}`}
            link={seg.link}
            displayText={seg.text}
            inline
            onOpenEmail={onOpenEmail}
          />
        ),
      )}
      {trailingLinks.map((link, idx) => (
        <Fragment key={`tr-${link.url}-${idx}`}>
          {' '}
          <StepLinkChip link={link} inline onOpenEmail={onOpenEmail} />
        </Fragment>
      ))}
    </span>
  );
}
