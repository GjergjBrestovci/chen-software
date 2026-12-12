import { useState } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { messages } from '../i18n/messages.en';
import { findEntity } from '../model/queries';
import type { ErDocument, Relationship } from '../model/types';
import { useDocumentStore } from '../store/documentStore';

/**
 * Role names for the ends of the selected self-relationship, shown in the
 * sidebar under the menu (SPEC.md §5). Two lines into one entity mean nothing
 * until each says what part it plays, as `supervisor` and `supervisee` do.
 *
 * Like the column panel it sits outside the menu, whose arrow-key navigation
 * would get in the way of typing. Each field stores its name on Enter or when
 * it loses focus, as one undo entry; Escape puts back what is stored.
 */

const text = messages.roles;

function nameOr(name: string): string {
  return name.trim().length > 0 ? name.trim() : messages.element.unnamed;
}

interface RoleFieldProps {
  relationship: Relationship;
  endIndex: number;
  label: string;
}

function RoleField({ relationship, endIndex, label }: RoleFieldProps): ReactElement {
  const setEndRole = useDocumentStore((state) => state.setEndRole);
  const stored = relationship.ends[endIndex]?.role ?? '';
  const [draft, setDraft] = useState(stored);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      setEndRole(relationship.id, endIndex, draft);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(stored);
    }
  };

  return (
    <label className="chen-field">
      <span>{label}</span>
      <input
        value={draft}
        placeholder={text.placeholder}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setEndRole(relationship.id, endIndex, draft);
        }}
      />
    </label>
  );
}

interface RoleNamesProps {
  document: ErDocument;
  relationship: Relationship;
}

export function RoleNames({ document, relationship }: RoleNamesProps): ReactElement {
  return (
    <section
      className="chen-column-panel"
      aria-label={text.title(nameOr(relationship.name))}
      onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
        // The canvas listens on window; nothing typed in here is a shortcut.
        event.stopPropagation();
      }}
    >
      <span className="chen-menu-group-label">{text.label}</span>
      <p className="chen-panel-hint">{text.hint}</p>
      {relationship.ends.map((end, index) => (
        <RoleField
          // Keyed by the stored name, so undo or another edit starts a fresh
          // draft from what is really stored.
          key={`${relationship.id}:${String(index)}:${end.role ?? ''}`}
          relationship={relationship}
          endIndex={index}
          label={text.end(nameOr(findEntity(document.model, end.entityId)?.name ?? ''), index + 1)}
        />
      ))}
    </section>
  );
}
