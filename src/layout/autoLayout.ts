import { shapeSizeFor } from '../geometry';
import type { Point, Size } from '../geometry';
import { messages } from '../i18n/messages.en';
import { moveElements } from '../model/operations';
import type { ElementMove } from '../model/operations';
import { attributesOf } from '../model/queries';
import type { ErDocument, Id, Position } from '../model/types';
import { absoluteBoxes } from './boxes';
import { GRID_SIZE, snapToGrid } from './types';

/**
 * "Tidy up": rearranges a whole diagram in one step.
 *
 * Only positions change. Nothing in the model is touched, so a tidied diagram
 * checks and exports exactly as before (SPEC.md §1.3), and the store records
 * the result as a single undo entry.
 *
 * 1. Entities, relationship diamonds and ISA triangles are laid out by a small
 *    force simulation: every line pulls its two shapes together like a spring,
 *    and every pair of shapes pushes apart, so connected entities end up near
 *    each other with their diamond in between. Each shape is treated as a disc
 *    big enough for its attributes, so attribute ovals get room too.
 * 2. ISA triangles are kept below their superclass, and subclasses below the
 *    triangle, which is how the course draws them.
 * 3. Attributes are placed around their owner again, skipping the directions
 *    the owner's lines leave in, so ovals stop sitting on top of lines.
 * 4. Everything snaps to the grid and the diagram moves to the top left.
 *
 * It is deterministic: it starts from the current positions and uses no
 * randomness, so the same diagram always tidies the same way, and a student's
 * rough arrangement (who is left of whom) tends to survive.
 */

/** Clear space kept between the discs of two shapes. */
export const LAYOUT_GAP = 40;
/** Where the tidied diagram's top-left corner goes. */
export const LAYOUT_MARGIN = 40;

const ITERATIONS = 400;
/** How far one shape may move in one step at the start; it cools to zero. */
const START_STEP = 60;
const SPRING = 0.08;
const PUSH = 0.5;
/** A weak pull towards the middle keeps separate groups from drifting apart. */
const GRAVITY = 0.01;
/** Extra length of a line beyond the two discs touching. */
const LINE_SLACK = 60;
/** Spacing between successive rings of attributes, as `findFreeOffset` uses. */
const RING_STEP = 44;
const ATTRIBUTE_GAP = 24;

interface LayoutNode {
  id: Id;
  size: Size;
  /** Radius of the disc the shape and its attributes need. */
  radius: number;
  center: Point;
}

interface Link {
  a: number;
  b: number;
}

/** Attributes of `ownerId`, parts of composites included, as a nested size. */
function attributeReach(document: ErDocument, ownerId: Id): number {
  const attributes = attributesOf(document.model, ownerId);
  if (attributes.length === 0) {
    return 0;
  }
  const widest = Math.max(
    ...attributes.map((attribute) => {
      const size = shapeSizeFor('ellipse', attribute.name);
      return Math.max(size.width, size.height) + attributeReach(document, attribute.id);
    }),
  );
  // findFreeOffset tries twelve directions per ring before moving out a ring.
  const rings = Math.ceil(attributes.length / 8);
  return widest + ATTRIBUTE_GAP + (rings - 1) * RING_STEP;
}

function layoutNodes(document: ErDocument): LayoutNode[] {
  const { model } = document;
  const boxes = absoluteBoxes(document);
  const shapes = [
    ...model.entities.map((entity) => ({ id: entity.id, size: shapeSizeFor('rect', entity.name) })),
    ...model.relationships.map((relationship) => ({
      id: relationship.id,
      size: shapeSizeFor('diamond', relationship.name),
    })),
    ...model.specializations.map((spec) => ({
      id: spec.id,
      size: shapeSizeFor('triangle', messages.element.specialization),
    })),
  ];
  return shapes.map(({ id, size }) => ({
    id,
    size,
    radius: Math.hypot(size.width, size.height) / 2 + attributeReach(document, id),
    center: { ...(boxes.get(id)?.center ?? { x: 0, y: 0 }) },
  }));
}

function layoutLinks(document: ErDocument, index: ReadonlyMap<Id, number>): Link[] {
  const links: Link[] = [];
  const link = (from: Id, to: Id): void => {
    const a = index.get(from);
    const b = index.get(to);
    if (a !== undefined && b !== undefined && a !== b) {
      links.push({ a, b });
    }
  };
  for (const relationship of document.model.relationships) {
    // A self-relationship pulls its diamond to the entity once, not twice.
    for (const entityId of new Set(relationship.ends.map((end) => end.entityId))) {
      link(relationship.id, entityId);
    }
  }
  for (const spec of document.model.specializations) {
    link(spec.id, spec.superId);
    for (const subId of spec.subIds) {
      link(spec.id, subId);
    }
  }
  return links;
}

/**
 * Shapes that start on the same spot cannot push each other apart (there is
 * no direction to push in), so those are first spread on a small spiral.
 */
function separateCoincident(nodes: LayoutNode[]): void {
  const seen = new Map<string, number>();
  nodes.forEach((node) => {
    const key = `${String(Math.round(node.center.x))},${String(Math.round(node.center.y))}`;
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    if (count > 0) {
      const angle = count * 2.399963; // the golden angle, so the spiral never repeats
      const distance = 30 * Math.sqrt(count);
      node.center = {
        x: node.center.x + Math.cos(angle) * distance,
        y: node.center.y + Math.sin(angle) * distance,
      };
    }
  });
}

function clampStep(dx: number, dy: number, limit: number): Point {
  const length = Math.hypot(dx, dy);
  if (length <= limit || length === 0) {
    return { x: dx, y: dy };
  }
  return { x: (dx / length) * limit, y: (dy / length) * limit };
}

/** Keeps each ISA triangle below its superclass and the subclasses below it. */
function keepIsaUpright(document: ErDocument, nodes: LayoutNode[], index: Map<Id, number>): void {
  for (const spec of document.model.specializations) {
    const specNode = nodes[index.get(spec.id) ?? -1];
    const superNode = nodes[index.get(spec.superId) ?? -1];
    if (!specNode || !superNode) {
      continue;
    }
    const minSpecY = superNode.center.y + superNode.size.height / 2 + specNode.size.height / 2 + 40;
    if (specNode.center.y < minSpecY) {
      specNode.center.y = minSpecY;
    }
    for (const subId of spec.subIds) {
      const subNode = nodes[index.get(subId) ?? -1];
      if (!subNode) {
        continue;
      }
      const minSubY = specNode.center.y + specNode.size.height / 2 + subNode.size.height / 2 + 40;
      if (subNode.center.y < minSubY) {
        subNode.center.y = minSubY;
      }
    }
  }
}

/** Half the diagonal of a shape: the disc of the shape alone, without attributes. */
function core(node: LayoutNode): number {
  return Math.hypot(node.size.width, node.size.height) / 2;
}

/**
 * How long the line between two linked shapes should be. Attributes are
 * placed on the sides away from lines, so a line only needs to clear the two
 * shapes, not their whole attribute discs.
 */
function lineLength(a: LayoutNode, b: LayoutNode): number {
  return Math.max(core(a) + core(b) + LINE_SLACK, (a.radius + b.radius) * 0.75);
}

function simulate(document: ErDocument, nodes: LayoutNode[], links: Link[]): void {
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const linked = new Set(
    links.map(({ a, b }) => `${String(Math.min(a, b))}:${String(Math.max(a, b))}`),
  );
  const wantedGap = (i: number, j: number, a: LayoutNode, b: LayoutNode): number =>
    linked.has(`${String(i)}:${String(j)}`) ? lineLength(a, b) : a.radius + b.radius + LAYOUT_GAP;

  for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
    const cooling = 1 - iteration / ITERATIONS;
    const limit = Math.max(1, START_STEP * cooling);
    const forces = nodes.map(() => ({ x: 0, y: 0 }));

    // Every pair pushes apart: hard when the discs overlap, gently otherwise.
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i];
        const b = nodes[j];
        if (!a || !b) continue;
        const dx = b.center.x - a.center.x;
        const dy = b.center.y - a.center.y;
        const distance = Math.max(1, Math.hypot(dx, dy));
        const wanted = wantedGap(i, j, a, b);
        const strength =
          distance < wanted ? (wanted - distance) * PUSH : (wanted * wanted) / distance / 200;
        const fx = (dx / distance) * strength;
        const fy = (dy / distance) * strength;
        forces[i] = { x: (forces[i]?.x ?? 0) - fx, y: (forces[i]?.y ?? 0) - fy };
        forces[j] = { x: (forces[j]?.x ?? 0) + fx, y: (forces[j]?.y ?? 0) + fy };
      }
    }

    // Every line pulls its two shapes towards touching, plus a little slack.
    for (const { a, b } of links) {
      const from = nodes[a];
      const to = nodes[b];
      if (!from || !to) continue;
      const dx = to.center.x - from.center.x;
      const dy = to.center.y - from.center.y;
      const distance = Math.max(1, Math.hypot(dx, dy));
      const stretch = (distance - lineLength(from, to)) * SPRING;
      const fx = (dx / distance) * stretch;
      const fy = (dy / distance) * stretch;
      forces[a] = { x: (forces[a]?.x ?? 0) + fx, y: (forces[a]?.y ?? 0) + fy };
      forces[b] = { x: (forces[b]?.x ?? 0) - fx, y: (forces[b]?.y ?? 0) - fy };
    }

    const middle = {
      x: nodes.reduce((sum, node) => sum + node.center.x, 0) / nodes.length,
      y: nodes.reduce((sum, node) => sum + node.center.y, 0) / nodes.length,
    };
    nodes.forEach((node, i) => {
      const force = forces[i] ?? { x: 0, y: 0 };
      const step = clampStep(
        force.x + (middle.x - node.center.x) * GRAVITY,
        force.y + (middle.y - node.center.y) * GRAVITY,
        limit,
      );
      node.center = { x: node.center.x + step.x, y: node.center.y + step.y };
    });

    keepIsaUpright(document, nodes, index);
  }

  // The simulation can end with discs still slightly overlapping; push those
  // apart directly until none do (or a pass budget runs out).
  for (let pass = 0; pass < 200; pass += 1) {
    let moved = false;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i];
        const b = nodes[j];
        if (!a || !b) continue;
        const dx = b.center.x - a.center.x;
        const dy = b.center.y - a.center.y;
        const distance = Math.hypot(dx, dy);
        const wanted = Math.min(wantedGap(i, j, a, b), a.radius + b.radius + LAYOUT_GAP / 2);
        if (distance >= wanted) continue;
        moved = true;
        const ux = distance === 0 ? 1 : dx / distance;
        const uy = distance === 0 ? 0 : dy / distance;
        const half = (wanted - distance) / 2 + 0.5;
        a.center = { x: a.center.x - ux * half, y: a.center.y - uy * half };
        b.center = { x: b.center.x + ux * half, y: b.center.y + uy * half };
      }
    }
    keepIsaUpright(document, nodes, index);
    if (!moved) break;
  }
}

interface Placed {
  center: Point;
  size: Size;
}

interface Segment {
  from: Point;
  to: Point;
}

/** Directions tried on each ring around the owner. */
const DIRECTIONS = Array.from({ length: 16 }, (_, i) => (i * Math.PI) / 8);
const MAX_RINGS = 6;
/** Clear space between an attribute and other shapes or lines. */
const CLEARANCE = 10;

function boxesClash(a: Placed, b: Placed, gap: number): boolean {
  return (
    Math.abs(a.center.x - b.center.x) < (a.size.width + b.size.width) / 2 + gap &&
    Math.abs(a.center.y - b.center.y) < (a.size.height + b.size.height) / 2 + gap
  );
}

/** True when `segment` passes through `box`, widened by `gap`. */
function segmentHitsBox(segment: Segment, box: Placed, gap: number): boolean {
  const halfW = box.size.width / 2 + gap;
  const halfH = box.size.height / 2 + gap;
  const steps = 24;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = segment.from.x + (segment.to.x - segment.from.x) * t;
    const y = segment.from.y + (segment.to.y - segment.from.y) * t;
    if (Math.abs(x - box.center.x) < halfW && Math.abs(y - box.center.y) < halfH) {
      return true;
    }
  }
  return false;
}

/** Angle difference folded into [0, π]. */
function angleBetween(a: number, b: number): number {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
}

/**
 * Places every attribute around its owner again, owners before their parts.
 * Each one takes the free spot nearest the side facing away from its owner's
 * lines, never on top of another shape and never across a line.
 */
function placeAttributes(
  document: ErDocument,
  centers: ReadonlyMap<Id, Point>,
  sizes: ReadonlyMap<Id, Size>,
): ElementMove[] {
  const { model } = document;
  const placed = new Map<Id, Placed>();
  for (const [id, center] of centers) {
    const size = sizes.get(id);
    if (size) placed.set(id, { center, size });
  }

  const segments: Segment[] = [];
  const linesOf = new Map<Id, Point[]>();
  const addLine = (a: Id, b: Id): void => {
    const from = placed.get(a)?.center;
    const to = placed.get(b)?.center;
    if (!from || !to || a === b) return;
    segments.push({ from, to });
    linesOf.set(a, [...(linesOf.get(a) ?? []), to]);
    linesOf.set(b, [...(linesOf.get(b) ?? []), from]);
  };
  for (const relationship of model.relationships) {
    for (const end of relationship.ends) addLine(relationship.id, end.entityId);
  }
  for (const spec of model.specializations) {
    addLine(spec.id, spec.superId);
    for (const subId of spec.subIds) addLine(spec.id, subId);
  }

  const moves: ElementMove[] = [];
  const queue: Id[] = [...centers.keys()];
  while (queue.length > 0) {
    const ownerId = queue.shift();
    const owner = ownerId === undefined ? undefined : placed.get(ownerId);
    if (ownerId === undefined || !owner) continue;

    for (const attribute of attributesOf(model, ownerId)) {
      const size = shapeSizeFor('ellipse', attribute.name);
      // Face away from the owner's lines; with none, below comes first.
      const others = linesOf.get(ownerId) ?? [];
      const pull = others.reduce(
        (sum, point) => {
          const dx = point.x - owner.center.x;
          const dy = point.y - owner.center.y;
          const length = Math.hypot(dx, dy) || 1;
          return { x: sum.x + dx / length, y: sum.y + dy / length };
        },
        { x: 0, y: 0 },
      );
      const away = Math.hypot(pull.x, pull.y) < 1e-6 ? Math.PI / 2 : Math.atan2(-pull.y, -pull.x);
      const order = [...DIRECTIONS].sort(
        (a, b) => angleBetween(a, away) - angleBetween(b, away) || a - b,
      );

      let chosen: Point | null = null;
      // When every spot clashes, the one with the fewest clashes wins.
      let fallback: { center: Point; clashes: number } | null = null;
      for (let ring = 0; ring < MAX_RINGS && !chosen; ring += 1) {
        const radiusX = owner.size.width / 2 + size.width / 2 + ATTRIBUTE_GAP + ring * RING_STEP;
        const radiusY = owner.size.height / 2 + size.height / 2 + ATTRIBUTE_GAP + ring * RING_STEP;
        for (const angle of order) {
          const center = {
            x: owner.center.x + Math.cos(angle) * radiusX,
            y: owner.center.y + Math.sin(angle) * radiusY,
          };
          const candidate = { center, size };
          const ownLine = { from: owner.center, to: center };
          const trimmed = {
            from: pointToward(ownLine, owner, true),
            to: pointToward(ownLine, candidate, false),
          };
          let clashes = 0;
          for (const [id, other] of placed) {
            if (id === ownerId) continue;
            if (boxesClash(candidate, other, CLEARANCE)) clashes += 1;
            if (segmentHitsBox(trimmed, other, 0)) clashes += 1;
          }
          for (const segment of segments) {
            if (segmentHitsBox(segment, candidate, CLEARANCE)) clashes += 1;
          }
          if (clashes === 0) {
            chosen = center;
            break;
          }
          if (!fallback || clashes < fallback.clashes) {
            fallback = { center, clashes };
          }
        }
      }
      const center = chosen ?? fallback?.center ?? owner.center;
      placed.set(attribute.id, { center, size });
      segments.push({ from: owner.center, to: center });
      linesOf.set(ownerId, [...others, center]);
      linesOf.set(attribute.id, [owner.center]);
      moves.push({
        id: attribute.id,
        // Stored relative to the owner's top-left corner.
        position: {
          x: Math.round(center.x - size.width / 2 - (owner.center.x - owner.size.width / 2)),
          y: Math.round(center.y - size.height / 2 - (owner.center.y - owner.size.height / 2)),
        },
      });
      queue.push(attribute.id);
    }
  }
  return moves;
}

/** The end of `line` where it leaves `shape`'s box, so a shape's own outline is not a clash. */
function pointToward(line: Segment, shape: Placed, fromStart: boolean): Point {
  const origin = fromStart ? line.from : line.to;
  const target = fromStart ? line.to : line.from;
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const tx = dx === 0 ? Infinity : shape.size.width / 2 / Math.abs(dx);
  const ty = dy === 0 ? Infinity : shape.size.height / 2 / Math.abs(dy);
  const t = Math.min(1, Math.min(tx, ty) + 0.02);
  return { x: origin.x + dx * t, y: origin.y + dy * t };
}

/** The tidied document. Returns `document` itself when it has nothing to lay out. */
export function autoLayout(document: ErDocument): ErDocument {
  const nodes = layoutNodes(document);
  if (nodes.length === 0) {
    return document;
  }
  separateCoincident(nodes);
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  simulate(document, nodes, layoutLinks(document, index));

  const topLeft = (node: LayoutNode): Position => ({
    x: snapToGrid(node.center.x - node.size.width / 2),
    y: snapToGrid(node.center.y - node.size.height / 2),
  });
  const moves: ElementMove[] = nodes.map((node) => ({ id: node.id, position: topLeft(node) }));

  const centers = new Map(
    nodes.map((node) => {
      const position = topLeft(node);
      return [
        node.id,
        { x: position.x + node.size.width / 2, y: position.y + node.size.height / 2 },
      ];
    }),
  );
  moves.push(
    ...placeAttributes(document, centers, new Map(nodes.map((node) => [node.id, node.size]))),
  );

  // Move the whole diagram, attributes included, to the top left.
  const laidOut = moveElements(document, moves);
  const boxes = [...absoluteBoxes(laidOut).values()];
  const minX = Math.min(...boxes.map((box) => box.center.x - box.size.width / 2));
  const minY = Math.min(...boxes.map((box) => box.center.y - box.size.height / 2));
  const shift = {
    x: snapToGrid(LAYOUT_MARGIN - minX, GRID_SIZE),
    y: snapToGrid(LAYOUT_MARGIN - minY, GRID_SIZE),
  };
  return moveElements(
    laidOut,
    nodes.map((node) => {
      const position = topLeft(node);
      return { id: node.id, position: { x: position.x + shift.x, y: position.y + shift.y } };
    }),
  );
}
