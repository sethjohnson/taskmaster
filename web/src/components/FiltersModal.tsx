import { useEffect, useRef } from 'react';
import type { AreaRecord, OwnerType, SourceKind } from '../../../src/shared/types.ts';

export type ScopeFilter = 'all' | 'life' | 'work';

interface FiltersModalProps {
  open: boolean;
  scope: ScopeFilter;
  areaFilter: string | null;
  componentFilter: string | null;
  tagFilter: string | null;
  ownerFilter: 'all' | OwnerType;
  sourceFilter: 'all' | SourceKind;
  areas: AreaRecord[];
  openCountsByArea: Record<string, number>;
  components: Array<{ name: string; count: number }>;
  tags: Array<{ name: string; count: number }>;
  onChangeScope: (scope: ScopeFilter) => void;
  onChangeArea: (area: string | null) => void;
  onChangeComponent: (comp: string | null) => void;
  onChangeTag: (tag: string | null) => void;
  onChangeOwner: (owner: 'all' | OwnerType) => void;
  onChangeSource: (src: 'all' | SourceKind) => void;
  onReset: () => void;
  onClose: () => void;
}

export function FiltersModal({
  open,
  scope,
  areaFilter,
  componentFilter,
  tagFilter,
  ownerFilter,
  sourceFilter,
  areas,
  openCountsByArea,
  components,
  tags,
  onChangeScope,
  onChangeArea,
  onChangeComponent,
  onChangeTag,
  onChangeOwner,
  onChangeSource,
  onReset,
  onClose,
}: FiltersModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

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

  const lifeAreas = areas.filter((a) => a.kind === 'life' && ((openCountsByArea[a.key] ?? 0) > 0 || a.key === areaFilter));
  const workAreas = areas.filter((a) => a.kind === 'work' && ((openCountsByArea[a.key] ?? 0) > 0 || a.key === areaFilter));

  return (
    <dialog ref={dialogRef} closedby="any" className="sheet-dialog" aria-labelledby="filters-title">
      <div className="dialog-inner">
        <div className="dialog-header">
          <h1 id="filters-title" className="dialog-title">
            Filters
          </h1>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            <button type="button" className="btn btn-sm" onClick={onReset}>
              Reset
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
              Done
            </button>
          </div>
        </div>

        <div className="field">
          <label>Scope</label>
          <div className="chip-wrap">
            {(['all', 'life', 'work'] as const).map((s) => (
              <button
                key={s}
                type="button"
                className={`chip${scope === s ? ' active' : ''}`}
                onClick={() => onChangeScope(s)}
              >
                {s === 'all' ? 'All' : s === 'life' ? 'Life' : 'Work'}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label>Life Areas</label>
          <div className="chip-wrap">
            <button
              type="button"
              className={`chip${areaFilter === null ? ' active' : ''}`}
              onClick={() => {
                onChangeArea(null);
                onChangeComponent(null);
              }}
            >
              Any area
            </button>
            {lifeAreas.map((a) => (
              <button
                key={a.key}
                type="button"
                className={`chip${areaFilter === a.key ? ' active' : ''}`}
                onClick={() => {
                  onChangeArea(areaFilter === a.key ? null : a.key);
                  onChangeComponent(null);
                }}
              >
                {a.label} ({openCountsByArea[a.key] ?? 0})
              </button>
            ))}
          </div>
        </div>

        {workAreas.length > 0 && (
          <div className="field">
            <label>Work &amp; Ops Areas</label>
            <div className="chip-wrap">
              {workAreas.map((a) => (
                <button
                  key={a.key}
                  type="button"
                  className={`chip${areaFilter === a.key ? ' active' : ''}`}
                  onClick={() => {
                    onChangeArea(areaFilter === a.key ? null : a.key);
                    onChangeComponent(null);
                  }}
                >
                  {a.label} ({openCountsByArea[a.key] ?? 0})
                </button>
              ))}
            </div>
          </div>
        )}

        {components.length > 0 && (
          <div className="field">
            <label>Component</label>
            <div className="chip-wrap">
              <button
                type="button"
                className={`chip${componentFilter === null ? ' active' : ''}`}
                onClick={() => onChangeComponent(null)}
              >
                All components
              </button>
              {components.map((c) => (
                <button
                  key={c.name}
                  type="button"
                  className={`chip${componentFilter === c.name ? ' active' : ''}`}
                  onClick={() => onChangeComponent(componentFilter === c.name ? null : c.name)}
                >
                  {c.name} ({c.count})
                </button>
              ))}
            </div>
          </div>
        )}

        {tags.length > 0 && (
          <div className="field">
            <label>Tags</label>
            <div className="chip-wrap">
              {tags.map((t) => (
                <button
                  key={t.name}
                  type="button"
                  className={`chip${tagFilter === t.name ? ' active' : ''}`}
                  onClick={() => onChangeTag(tagFilter === t.name ? null : t.name)}
                >
                  #{t.name} ({t.count})
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="field-grid">
          <div className="field">
            <label>Owner</label>
            <div className="chip-wrap">
              {(['all', 'human', 'agent'] as const).map((o) => (
                <button
                  key={o}
                  type="button"
                  className={`chip${ownerFilter === o ? ' active' : ''}`}
                  onClick={() => onChangeOwner(o)}
                >
                  {o === 'all' ? 'All' : o === 'human' ? 'Me' : 'Agent'}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <label>Source</label>
            <div className="chip-wrap">
              {(['all', 'local', 'github'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`chip${sourceFilter === s ? ' active' : ''}`}
                  onClick={() => onChangeSource(s)}
                >
                  {s === 'all' ? 'All' : s === 'local' ? 'Local' : 'GitHub'}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
