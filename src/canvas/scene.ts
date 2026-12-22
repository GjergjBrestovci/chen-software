/* eslint-disable @typescript-eslint/consistent-type-definitions --
   React Flow constrains node and edge data to `Record<string, unknown>`. A type
   alias gets an implicit index signature and satisfies that; an interface does
   not. These must stay `type`. */
import type { Edge, Node } from '@xyflow/react';
import {
  arrowHeadAt,
  boxFromTopLeft,
  endLabelPlacement,
  floatingEdge,
  offsetEdge,
  shapeSizeFor,
  sideForOffset,
  spreadOffset,
  topLeftOf,
} from '../geometry';
import type { ArrowHead, EdgeSegment, Point, ShapeBox, Size } from '../geometry';
import { ANCHOR_HANDLE_ID } from './nodes/AnchorHandle';
import { messages } from '../i18n/messages.en';
import { colorFor } from '../model/presentation';
import { formatMinMax } from '../model/minMax';
import { isaConstraintText } from '../model/queries';
import type {
  Attribute,
  Cardinality,
  Color,
  ErDocument,
  Id,
  MinMax,
  Notation,
  Position,
  Relationship,
} from '../model/types';

/**
 * Turns the document into the nodes and edges React Flow renders.
 *
 * Pure, and deliberately one-directional: the canvas never edits this output,
 * it dispatches actions on `documentStore` and the next scene is rebuilt. That
 * is what keeps "moving shapes never changes validation" (SPEC.md §1.3) true by
 * construction rather than by discipline.
 *
 * Every measurement comes from `geometry/`, the same functions the PDF exporter
 * will use, so the export cannot drift from what the student sees.
 */

/** Colour a component is drawn in, or `null` to follow the interface ink. */
export type ComponentColor = Color | null;

/** `doubled`: a weak entity, identifying relationship or multivalued attribute (SPEC.md §6). */
export type EntityNodeData = {
  label: string;
  renaming: boolean;
  color: ComponentColor;
  doubled: boolean;
};
export type RelationshipNodeData = {
  label: string;
  renaming: boolean;
  color: ComponentColor;
  doubled: boolean;
};
export type AttributeNodeData = {
  label: string;
  renaming: boolean;
  color: ComponentColor;
  doubled: boolean;
  /** Dashed outline: a derived attribute. */
  dashed: boolean;
  /** Solid underline: a key. */
  isKey: boolean;
  /** Dashed underline: a weak entity's partial key. */
  isPartialKey: boolean;
  /** Crown marker: a primary key. */
  isPrimaryKey: boolean;
  /** Cable marker: a foreign key (relational, not ER). */
  isForeignKey: boolean;
  /** No marker: a composite, the only attribute that may own parts. */
  isComposite: boolean;
};

/**
 * The ISA triangle. `label` is the fixed word ISA — specializations have no
 * name, so `renaming` is always false — and `constraint` is the course
 * notation text drawn above the apex.
 */
export type SpecializationNodeData = {
  label: string;
  renaming: boolean;
  color: ComponentColor;
  constraint: string;
};

export type AppNode =
  | Node<EntityNodeData, 'entity'>
  | Node<RelationshipNodeData, 'relationship'>
  | Node<AttributeNodeData, 'attribute'>
  | Node<SpecializationNodeData, 'specialization'>;

export type CardinalityLabel = {
  relationshipId: Id;
  endIndex: number;
  /** Which of the two values below the chip shows and edits. */
  notation: Notation;
  value: Cardinality | null;
  minMax: MinMax | null;
  position: Point;
};

/** A role name beside a relationship end, as on a self-relationship. */
export type RoleLabel = {
  text: string;
  position: Point;
};

export type ChenEdgeData = {
  segment: EdgeSegment;
  /** Present on relationship edges, absent on attribute-to-owner lines. */
  label: CardinalityLabel | null;
  /** Present on relationship ends that have a role name. */
  role?: RoleLabel | null;
  /** The ISA link to a superclass carries an arrowhead pointing at it. */
  arrow: ArrowHead | null;
};

export type AppEdge = Edge<ChenEdgeData, 'chen'>;

export interface SceneInput {
  document: ErDocument;
  selectedIds: readonly Id[];
  renamingId: Id | null;
  /** Live positions while dragging, in the same space as `layout.positions`. */
  dragPositions?: Readonly<Record<Id, Position>>;
}

export interface Scene {
  nodes: AppNode[];
  edges: AppEdge[];
  /** Absolute boxes, keyed by element id. Exposed for hit-testing and tests. */
  boxes: Map<Id, ShapeBox>;
}

const ORIGIN: Position = { x: 0, y: 0 };

/**
 * Sizes declared for React Flow, which hides an edge whose endpoints it thinks
 * are unmeasured.
 *
 * This scene is rebuilt from the document on every drag frame, so every node
 * arrives as a fresh object. React Flow's `parseHandles` keeps a node's
 * measured handle bounds across such a rebuild only when the new object
 * carries `measured`; without it the bounds are discarded and every line in the
 * diagram disappears for the duration of the drag.
 *
 * Declaring `handles` as well would be a mistake: React Flow then builds the
 * bounds from what is declared and never uses the real measurements, which
 * breaks dragging a connection between entities.
 */
function declaredSize(size: Size): { width: number; height: number } {
  return { width: size.width, height: size.height };
}

export function cardinalityEdgeId(relationshipId: Id, endIndex: number): string {
  return `card:${relationshipId}:${String(endIndex)}`;
}

export function attributeEdgeId(attributeId: Id): string {
  return `attr:${attributeId}`;
}

/** The line between an ISA triangle and one of its participants. */
export function isaEdgeId(specId: Id, otherId: Id): string {
  return `isa:${specId}:${otherId}`;
}

export function buildScene(input: SceneInput): Scene {
  const { document, renamingId } = input;
  const { model, layout, presentation } = document;
  const selected = new Set(input.selectedIds);
  const drag = input.dragPositions ?? {};

  const positionOf = (id: Id): Position => drag[id] ?? layout.positions[id] ?? ORIGIN;

  const nodes: AppNode[] = [];
  const boxes = new Map<Id, ShapeBox>();
  const placedAttributes: { attribute: Attribute; box: ShapeBox; ownerBox: ShapeBox }[] = [];
  const placedRelationships: { relationship: Relationship; box: ShapeBox }[] = [];

  for (const entity of model.entities) {
    const size = shapeSizeFor('rect', entity.name);
    const position = positionOf(entity.id);
    nodes.push({
      id: entity.id,
      type: 'entity',
      position,
      width: size.width,
      height: size.height,
      measured: declaredSize(size),
      selected: selected.has(entity.id),
      data: {
        label: entity.name,
        renaming: renamingId === entity.id,
        color: colorFor(presentation, entity.id, 'entity'),
        doubled: entity.kind === 'weak',
      },
    });
    boxes.set(entity.id, boxFromTopLeft('rect', position, size));
  }

  const specName = messages.element.specialization;
  for (const spec of model.specializations) {
    const size = shapeSizeFor('triangle', specName);
    const position = positionOf(spec.id);
    nodes.push({
      id: spec.id,
      type: 'specialization',
      position,
      width: size.width,
      height: size.height,
      measured: declaredSize(size),
      selected: selected.has(spec.id),
      data: {
        label: specName,
        renaming: false,
        color: colorFor(presentation, spec.id, 'specialization'),
        constraint: isaConstraintText(spec.coverage, spec.overlap),
      },
    });
    boxes.set(spec.id, boxFromTopLeft('triangle', position, size));
  }

  for (const relationship of model.relationships) {
    const size = shapeSizeFor('diamond', relationship.name);
    const position = positionOf(relationship.id);
    nodes.push({
      id: relationship.id,
      type: 'relationship',
      position,
      width: size.width,
      height: size.height,
      measured: declaredSize(size),
      selected: selected.has(relationship.id),
      data: {
        label: relationship.name,
        renaming: renamingId === relationship.id,
        color: colorFor(presentation, relationship.id, 'relationship'),
        doubled: relationship.kind === 'identifying',
      },
    });
    const box = boxFromTopLeft('diamond', position, size);
    boxes.set(relationship.id, box);
    placedRelationships.push({ relationship, box });
  }

  /**
   * Attributes are placed owner-before-part, in waves.
   *
   * Two reasons, both load-bearing. React Flow needs a parent node to appear
   * before its children, and model order does not guarantee that. And a part of
   * a composite stores its offset relative to that composite, which is itself
   * relative to an entity, so the absolute position has to accumulate down the
   * chain rather than adding one stored offset to another.
   *
   * Anything still unplaced when a wave adds nothing has a missing or cyclic
   * owner. The schema rejects such a file, so this only guards a model damaged
   * in memory; those attributes are skipped rather than drawn in the wrong place.
   */
  let unplaced = [...model.attributes];

  for (;;) {
    // Pairing each attribute with its owner's box here means the edge loop
    // below never has to ask whether the owner exists.
    const ready = unplaced.flatMap((attribute) => {
      const ownerBox = boxes.get(attribute.ownerId);
      return ownerBox ? [{ attribute, ownerBox }] : [];
    });
    if (ready.length === 0) {
      break;
    }

    for (const { attribute, ownerBox } of ready) {
      const ownerTopLeft = topLeftOf(ownerBox);
      const size = shapeSizeFor('ellipse', attribute.name);
      const offset = positionOf(attribute.id);
      const topLeft = { x: ownerTopLeft.x + offset.x, y: ownerTopLeft.y + offset.y };

      nodes.push({
        id: attribute.id,
        type: 'attribute',
        // Relative to the owner, which is exactly what React Flow wants from a
        // child node, so dragging the owner moves it for free (SPEC.md §5).
        parentId: attribute.ownerId,
        position: offset,
        width: size.width,
        height: size.height,
        measured: declaredSize(size),
        selected: selected.has(attribute.id),
        data: {
          label: attribute.name,
          renaming: renamingId === attribute.id,
          color: colorFor(presentation, attribute.id, 'attribute'),
          doubled: attribute.shape === 'multivalued',
          dashed: attribute.shape === 'derived',
          isKey: attribute.identifier !== 'none',
          isPartialKey: attribute.identifier === 'partial',
          isPrimaryKey: attribute.identifier === 'key',
          isForeignKey: attribute.foreignKey,
          isComposite: attribute.shape === 'composite',
        },
      });

      const box = boxFromTopLeft('ellipse', topLeft, size);
      boxes.set(attribute.id, box);
      placedAttributes.push({ attribute, box, ownerBox });
    }

    const justPlaced = new Set(ready.map(({ attribute }) => attribute.id));
    unplaced = unplaced.filter((attribute) => !justPlaced.has(attribute.id));
  }

  const edges: AppEdge[] = [];

  for (const { attribute, box, ownerBox } of placedAttributes) {
    edges.push({
      id: attributeEdgeId(attribute.id),
      type: 'chen',
      source: attribute.id,
      target: attribute.ownerId,
      sourceHandle: ANCHOR_HANDLE_ID,
      targetHandle: ANCHOR_HANDLE_ID,
      selectable: false,
      data: { segment: floatingEdge(box, ownerBox), label: null, arrow: null },
    });
  }

  for (const spec of model.specializations) {
    const triangle = boxes.get(spec.id);
    if (triangle === undefined) {
      continue;
    }
    const superBox = boxes.get(spec.superId);
    if (superBox !== undefined) {
      const superLink = floatingEdge(superBox, triangle);
      edges.push({
        id: isaEdgeId(spec.id, spec.superId),
        type: 'chen',
        source: spec.superId,
        target: spec.id,
        sourceHandle: ANCHOR_HANDLE_ID,
        targetHandle: ANCHOR_HANDLE_ID,
        selectable: false,
        // The line starts on the superclass's outline; the arrow points back
        // along it, so the tip touches the superclass.
        data: {
          segment: superLink,
          label: null,
          arrow: arrowHeadAt(superLink.start, superLink.end),
        },
      });
    }
    for (const subId of spec.subIds) {
      const subBox = boxes.get(subId);
      if (subBox === undefined) {
        continue;
      }
      edges.push({
        id: isaEdgeId(spec.id, subId),
        type: 'chen',
        source: spec.id,
        target: subId,
        sourceHandle: ANCHOR_HANDLE_ID,
        targetHandle: ANCHOR_HANDLE_ID,
        selectable: false,
        data: { segment: floatingEdge(triangle, subBox), label: null, arrow: null },
      });
    }
  }

  for (const { relationship, box: diamond } of placedRelationships) {
    // Ends that share an entity, as on a self-relationship, each get their own
    // line and labels, spread the same way the PDF export spreads them.
    const seen = new Map<Id, number>();

    relationship.ends.forEach((end, index) => {
      const entity = boxes.get(end.entityId);
      if (!entity) {
        return;
      }
      const nth = seen.get(end.entityId) ?? 0;
      seen.set(end.entityId, nth + 1);
      const sharing = relationship.ends.filter((other) => other.entityId === end.entityId).length;
      const offset = spreadOffset(nth, sharing);
      const segment = offsetEdge(entity, diamond, offset);
      const placement = endLabelPlacement(segment, {
        side: sideForOffset(offset),
        role: end.role,
        ...(document.notation === 'min-max' ? { text: formatMinMax(end.minMax) } : {}),
      });

      edges.push({
        id: cardinalityEdgeId(relationship.id, index),
        type: 'chen',
        source: end.entityId,
        target: relationship.id,
        sourceHandle: ANCHOR_HANDLE_ID,
        targetHandle: ANCHOR_HANDLE_ID,
        selectable: false,
        data: {
          segment,
          // The label belongs to the entity this end counts (SPEC.md §5).
          label: {
            relationshipId: relationship.id,
            endIndex: index,
            notation: document.notation,
            value: end.cardinality,
            minMax: end.minMax,
            position: placement.position,
          },
          role:
            end.role !== null && placement.rolePosition !== null
              ? { text: end.role, position: placement.rolePosition }
              : null,
          arrow: null,
        },
      });
    });
  }

  return { nodes, edges, boxes };
}

/** Room between an entity and the diamond of a new self-relationship. */
const SELF_RELATIONSHIP_GAP = 72;

/**
 * Where a new self-relationship's diamond goes: beside its entity, to the
 * right, so both of its lines are visible. The midpoint of an entity and itself
 * would bury the diamond under the entity.
 */
export function besideEntity(
  boxes: ReadonlyMap<Id, ShapeBox>,
  entityId: Id,
  diamondName: string,
): Position {
  const entity = boxes.get(entityId);
  const size = shapeSizeFor('diamond', diamondName);
  const centerX = (entity?.center.x ?? 0) + (entity?.size.width ?? 0) / 2;
  const centerY = entity?.center.y ?? 0;

  return { x: centerX + SELF_RELATIONSHIP_GAP, y: centerY - size.height / 2 };
}

/** Midpoint between two elements, used to place a new relationship diamond. */
export function midpointBetween(
  boxes: ReadonlyMap<Id, ShapeBox>,
  firstId: Id,
  secondId: Id,
  diamondName: string,
): Position {
  const first = boxes.get(firstId);
  const second = boxes.get(secondId);
  const size = shapeSizeFor('diamond', diamondName);

  const centerX = ((first?.center.x ?? 0) + (second?.center.x ?? 0)) / 2;
  const centerY = ((first?.center.y ?? 0) + (second?.center.y ?? 0)) / 2;

  return { x: centerX - size.width / 2, y: centerY - size.height / 2 };
}
