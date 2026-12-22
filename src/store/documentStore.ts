import { create } from 'zustand';
import { temporal } from 'zundo';
import { autoLayout } from '../layout/autoLayout';
import { attributeOffsetFor, specializationPositionFor } from '../layout/placement';
import { nextCardinality } from '../model/cardinality';
import { createId } from '../model/ids';
import * as operations from '../model/operations';
import { findElementKind, findElementName, findRelationship } from '../model/queries';
import type {
  AttributeIdentifier,
  AttributeShape,
  Cardinality,
  Color,
  ColumnSpec,
  ComponentTheme,
  EntityKind,
  ErDocument,
  Id,
  MinMax,
  Notation,
  Participation,
  Position,
  RelationshipKind,
  SpecializationOverlap,
} from '../model/types';

/**
 * The document is the single source of truth. React Flow's nodes and edges are
 * derived from it every render (see `canvas/scene.ts`), never the other way
 * round, which is what makes SPEC.md §1.3 structurally true: layout lives in
 * the same document but in a separate field, and nothing in the canvas can
 * reach the semantic model except through these actions.
 *
 * Every action is exactly one user-visible step, so `zundo` records exactly one
 * history entry for it (SPEC.md §5). A drag is not an action: the canvas keeps
 * in-progress positions in local state and calls `moveMany` once, on drag stop.
 */
export interface DocumentStore {
  document: ErDocument;

  addEntityAt: (position: Position) => Id;
  addAttributeTo: (ownerId: Id) => Id;
  addRelationshipBetween: (entityIds: readonly Id[], position: Position) => Id;
  addSpecializationFrom: (superId: Id, subIds: readonly Id[]) => Id;
  attachSpecializationSub: (specId: Id, entityId: Id) => void;
  detachSpecializationSub: (specId: Id, subId: Id) => void;
  setSpecializationCoverage: (ids: Id | readonly Id[], coverage: Participation) => void;
  setSpecializationOverlap: (ids: Id | readonly Id[], overlap: SpecializationOverlap) => void;
  rename: (id: Id, name: string) => void;
  setCardinality: (relationshipId: Id, endIndex: number, value: Cardinality | null) => void;
  cycleCardinality: (relationshipId: Id, endIndex: number) => void;
  setMinMax: (relationshipId: Id, endIndex: number, value: MinMax | null) => void;
  /** Trims the name; an empty one removes the role. */
  setEndRole: (relationshipId: Id, endIndex: number, role: string | null) => void;
  setNotation: (notation: Notation) => void;
  // These take one id or several. Several is still one undo entry, and it is
  // all or nothing: one id the model refuses leaves every one unchanged.
  setEntityKind: (ids: Id | readonly Id[], kind: EntityKind) => void;
  setRelationshipKind: (ids: Id | readonly Id[], kind: RelationshipKind) => void;
  setAttributeShape: (ids: Id | readonly Id[], shape: AttributeShape) => void;
  setAttributeIdentifier: (ids: Id | readonly Id[], identifier: AttributeIdentifier) => void;
  setAttributeForeignKey: (ids: Id | readonly Id[], foreignKey: boolean) => void;
  setAttributeColumn: (id: Id, changes: Partial<ColumnSpec>) => void;
  setElementColor: (ids: Id | readonly Id[], color: Color | null) => void;
  setComponentTheme: (theme: ComponentTheme) => void;
  moveMany: (moves: readonly operations.ElementMove[]) => void;
  /** Rearranges the whole diagram ("Tidy up") as one undo entry. */
  tidyUp: () => void;
  remove: (ids: readonly Id[]) => void;
  setTitle: (title: string) => void;
  replaceDocument: (document: ErDocument) => void;
}

/** Applies `operation` to each id in turn, giving one document for one `set`. */
function forEachId(
  document: ErDocument,
  ids: Id | readonly Id[],
  operation: (document: ErDocument, id: Id) => ErDocument,
): ErDocument {
  return (typeof ids === 'string' ? [ids] : ids).reduce(operation, document);
}

export const useDocumentStore = create<DocumentStore>()(
  temporal(
    (set, get) => ({
      document: operations.createEmptyDocument(),

      addEntityAt: (position) => {
        const id = createId();
        set({ document: operations.addEntity(get().document, { id, name: '', position }) });
        return id;
      },

      addAttributeTo: (ownerId) => {
        const id = createId();
        const document = get().document;
        set({
          document: operations.addAttribute(document, {
            id,
            ownerId,
            name: '',
            offset: attributeOffsetFor(document, ownerId, ''),
          }),
        });
        return id;
      },

      addRelationshipBetween: (entityIds, position) => {
        const id = createId();
        set({
          document: operations.addRelationship(get().document, {
            id,
            name: '',
            entityIds,
            position,
          }),
        });
        return id;
      },

      addSpecializationFrom: (superId, subIds) => {
        const id = createId();
        const document = get().document;
        set({
          document: operations.addSpecialization(document, {
            id,
            superId,
            subIds,
            position: specializationPositionFor(document, superId, subIds),
          }),
        });
        return id;
      },

      attachSpecializationSub: (specId, entityId) => {
        set({ document: operations.addSpecializationSub(get().document, specId, entityId) });
      },

      detachSpecializationSub: (specId, subId) => {
        set({ document: operations.removeSpecializationSub(get().document, specId, subId) });
      },

      setSpecializationCoverage: (ids, coverage) => {
        set({
          document: forEachId(get().document, ids, (document, id) =>
            operations.setSpecializationCoverage(document, id, coverage),
          ),
        });
      },

      setSpecializationOverlap: (ids, overlap) => {
        set({
          document: forEachId(get().document, ids, (document, id) =>
            operations.setSpecializationOverlap(document, id, overlap),
          ),
        });
      },

      rename: (id, name) => {
        const document = get().document;
        // The triangle is drawn with the fixed word ISA; there is nothing to
        // commit, and the double-click guard means no student sees this path.
        if (findElementKind(document.model, id) === 'specialization') {
          return;
        }
        const current = findElementName(document.model, id);
        // Confirming a rename without changing anything must not fill the undo
        // history. An unknown id means the element was undone away while its
        // input still had focus; the blur that follows is not an error.
        if (current === undefined || current === name) {
          return;
        }
        set({ document: operations.renameElement(document, { id, name }) });
      },

      setCardinality: (relationshipId, endIndex, value) => {
        set({
          document: operations.setCardinality(get().document, {
            relationshipId,
            endIndex,
            cardinality: value,
          }),
        });
      },

      cycleCardinality: (relationshipId, endIndex) => {
        const document = get().document;
        const end = findRelationship(document.model, relationshipId)?.ends[endIndex];
        if (!end) {
          return;
        }
        set({
          document: operations.setCardinality(document, {
            relationshipId,
            endIndex,
            cardinality: nextCardinality(end.cardinality),
          }),
        });
      },

      setMinMax: (relationshipId, endIndex, value) => {
        const document = get().document;
        const current = findRelationship(document.model, relationshipId)?.ends[endIndex]?.minMax;
        // Confirming the pair already there must not fill the undo history.
        if (
          current !== undefined &&
          (current === value ||
            (current !== null &&
              value !== null &&
              current.min === value.min &&
              current.max === value.max))
        ) {
          return;
        }
        set({
          document: operations.setMinMax(document, { relationshipId, endIndex, minMax: value }),
        });
      },

      setEndRole: (relationshipId, endIndex, role) => {
        const document = get().document;
        const current = findRelationship(document.model, relationshipId)?.ends[endIndex]?.role;
        const trimmed = role?.trim() ?? '';
        const next = trimmed.length > 0 ? trimmed : null;
        // Confirming the name already there must not fill the undo history.
        if (current === undefined || current === next) {
          return;
        }
        set({
          document: operations.setEndRole(document, { relationshipId, endIndex, role: next }),
        });
      },

      setNotation: (notation) => {
        if (get().document.notation === notation) {
          return;
        }
        set({ document: operations.setNotation(get().document, notation) });
      },

      setEntityKind: (ids, kind) => {
        set({
          document: forEachId(get().document, ids, (document, id) =>
            operations.setEntityKind(document, id, kind),
          ),
        });
      },

      setRelationshipKind: (ids, kind) => {
        set({
          document: forEachId(get().document, ids, (document, id) =>
            operations.setRelationshipKind(document, id, kind),
          ),
        });
      },

      setAttributeShape: (ids, shape) => {
        set({
          document: forEachId(get().document, ids, (document, id) =>
            operations.setAttributeShape(document, id, shape),
          ),
        });
      },

      setAttributeIdentifier: (ids, identifier) => {
        set({
          document: forEachId(get().document, ids, (document, id) =>
            operations.setAttributeIdentifier(document, id, identifier),
          ),
        });
      },

      setAttributeForeignKey: (ids, foreignKey) => {
        set({
          document: forEachId(get().document, ids, (document, id) =>
            operations.setAttributeForeignKey(document, id, foreignKey),
          ),
        });
      },

      setAttributeColumn: (id, changes) => {
        set({ document: operations.setAttributeColumn(get().document, id, changes) });
      },

      setElementColor: (ids, color) => {
        set({
          document: forEachId(get().document, ids, (document, id) =>
            operations.setElementColor(document, id, color),
          ),
        });
      },

      setComponentTheme: (theme) => {
        set({ document: operations.setTheme(get().document, theme) });
      },

      moveMany: (moves) => {
        if (moves.length === 0) {
          return;
        }
        set({ document: operations.moveElements(get().document, moves) });
      },

      tidyUp: () => {
        const document = get().document;
        const tidied = autoLayout(document);
        if (tidied !== document) {
          set({ document: tidied });
        }
      },

      remove: (ids) => {
        set({ document: operations.deleteElements(get().document, ids) });
      },

      setTitle: (title) => {
        const document = get().document;
        if (document.title === title) {
          return;
        }
        set({ document: operations.setTitle(document, title) });
      },

      replaceDocument: (document) => {
        set({ document });
      },
    }),
    {
      // Only the document is undoable. Selection, snap and rename state are not.
      partialize: (state) => ({ document: state.document }),
      limit: 200,
      // Model operations return the *same* document when nothing changed, so
      // reference equality is enough to keep no-op actions out of the history.
      equality: (past, current) => past.document === current.document,
    },
  ),
);

/**
 * Replaces the document and drops the undo history with it.
 *
 * Opening a different diagram is a boundary, not a step: undoing across it
 * would splice two unrelated documents into one timeline. Used by import and
 * "new diagram" in milestone 7.
 */
export function loadDocument(document: ErDocument): void {
  useDocumentStore.getState().replaceDocument(document);
  useDocumentStore.temporal.getState().clear();
}
