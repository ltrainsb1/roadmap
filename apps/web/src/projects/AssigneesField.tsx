import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import type { MemberName } from './PanelLists.tsx';

interface AssigneesFieldProps {
  /** Prefix for element ids, so two panels never share one. */
  idPrefix: string;
  assigneeIds: readonly string[];
  /** The roadmap's members, to show by name and to assign. */
  members: readonly MemberName[];
  /** Whether assignees can be changed; each tick saves at once. */
  canAssign: boolean;
  onToggle: (userId: string, assigned: boolean) => void;
}

/**
 * The item's assignees as one row of names, label beside it. "Change" opens the member list under the row, with
 * a search field first, so a roadmap with many members is a short read until someone is being assigned.
 */
export function AssigneesField({ idPrefix, assigneeIds, members, canAssign, onToggle }: AssigneesFieldProps) {
  const labelId = useId();
  const pickerId = `${idPrefix}-assignee-picker`;
  const searchId = `${idPrefix}-assignee-search`;
  const toggleId = `${idPrefix}-assignee-toggle`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const opened = useRef(false);

  // Opening moves focus to the search field; closing hands it back to the button that opened the list.
  useEffect(() => {
    if (open) document.getElementById(searchId)?.focus();
    else if (opened.current) document.getElementById(toggleId)?.focus();
    opened.current = open;
  }, [open, searchId, toggleId]);

  const close = () => {
    setOpen(false);
    setQuery('');
  };
  // Escape closes the list only, not the panel around it.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    close();
  };

  const names = assigneeIds.map((userId) => members.find((m) => m.userId === userId)?.name).filter((n): n is string => n !== undefined);
  const q = query.trim().toLowerCase();
  const shown = q === '' ? members : members.filter((m) => m.name.toLowerCase().includes(q) || (m.email ?? '').toLowerCase().includes(q));

  return (
    <div className="prop-row" role="group" aria-labelledby={labelId}>
      <span id={labelId} className="prop-label">
        Assignees
      </span>
      <div className="prop-value">
        {names.length > 0 ? (
          <ul className="assignee-pills">
            {names.map((name) => (
              <li key={name} className="pill">
                {name}
              </li>
            ))}
          </ul>
        ) : (
          <span>Unassigned</span>
        )}
        {canAssign && (
          <Button
            id={toggleId}
            variant="link"
            aria-label="Change assignees"
            aria-expanded={open}
            aria-controls={pickerId}
            onClick={() => (open ? close() : setOpen(true))}
          >
            Change
          </Button>
        )}
      </div>
      {canAssign && open && (
        <div id={pickerId} className="assignee-picker" onKeyDown={onKeyDown}>
          <Field id={searchId} label="Search members" type="search" autoComplete="off" value={query} onChange={(e) => setQuery(e.target.value)} />
          {shown.map((m) => (
            <div className="check" key={m.userId}>
              <input
                id={`${idPrefix}-assignee-${m.userId}`}
                type="checkbox"
                checked={assigneeIds.includes(m.userId)}
                onChange={(e) => onToggle(m.userId, e.target.checked)}
              />
              <label htmlFor={`${idPrefix}-assignee-${m.userId}`}>{m.name}</label>
            </div>
          ))}
          {shown.length === 0 && <p className="hint">No members match.</p>}
          <Button onClick={close}>Done</Button>
        </div>
      )}
    </div>
  );
}
