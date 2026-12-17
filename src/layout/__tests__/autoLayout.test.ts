import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { LAYOUT_MARGIN, autoLayout } from '../autoLayout';
import { absoluteBoxes } from '../boxes';
import { GRID_SIZE } from '../types';
import { addEntity, addRelationship, createEmptyDocument } from '../../model/operations';
import { findAttribute } from '../../model/queries';
import { readDocumentJson } from '../../persistence/migrations';
import type { ErDocument, Id } from '../../model/types';
import type { ShapeBox } from '../../geometry';

function fixture(name: string): ErDocument {
  const outcome = readDocumentJson(
    readFileSync(`${process.cwd()}/fixtures/${name}.erd.json`, 'utf8'),
  );
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.value.document;
}

/** The same diagram with every entity, diamond and triangle piled into one corner. */
function messy(document: ErDocument): ErDocument {
  const positions = { ...document.layout.positions };
  const { entities, relationships, specializations } = document.model;
  [...entities, ...relationships, ...specializations].forEach((element, index) => {
    positions[element.id] = { x: (index * 37) % 200, y: (index * 53) % 150 };
  });
  return { ...document, layout: { positions } };
}

function clash(a: ShapeBox, b: ShapeBox): boolean {
  return (
    Math.abs(a.center.x - b.center.x) < (a.size.width + b.size.width) / 2 &&
    Math.abs(a.center.y - b.center.y) < (a.size.height + b.size.height) / 2
  );
}

/**
 * Pairs of shapes whose boxes overlap. An attribute and its own owner are left
 * out: the box of a diamond reaches past its outline, so an oval tucked into
 * the corner of its relationship's box is not touching the diamond.
 */
function overlaps(document: ErDocument): [Id, Id][] {
  const boxes = [...absoluteBoxes(document).entries()];
  const ownerOf = (id: Id): Id | undefined => findAttribute(document.model, id)?.ownerId;
  const found: [Id, Id][] = [];
  boxes.forEach(([a, boxA], i) => {
    for (const [b, boxB] of boxes.slice(i + 1)) {
      if (ownerOf(a) === b || ownerOf(b) === a) continue;
      if (clash(boxA, boxB)) found.push([a, b]);
    }
  });
  return found;
}

const FIXTURES = ['bookstore', 'university', 'zoo'] as const;

describe('autoLayout', () => {
  it('leaves an empty diagram alone', () => {
    const empty = createEmptyDocument();
    expect(autoLayout(empty)).toBe(empty);
  });

  for (const name of FIXTURES) {
    for (const [label, make] of [
      ['as drawn', (d: ErDocument) => d],
      ['piled up', messy],
    ] as const) {
      it(`untangles ${name} (${label}) so no two shapes overlap`, () => {
        const before = make(fixture(name));
        const after = autoLayout(before);
        expect(overlaps(after)).toEqual([]);
      });
    }

    it(`changes only positions in ${name}`, () => {
      const before = messy(fixture(name));
      const after = autoLayout(before);
      expect(after.model).toEqual(before.model);
      expect(after.title).toBe(before.title);
      expect(after.notation).toBe(before.notation);
      expect(Object.keys(after.layout.positions).sort()).toEqual(
        Object.keys(before.layout.positions).sort(),
      );
    });
  }

  it('is deterministic', () => {
    const before = messy(fixture('university'));
    expect(autoLayout(before).layout).toEqual(autoLayout(before).layout);
  });

  it('snaps shapes to the grid and moves the diagram to the top left', () => {
    const after = autoLayout(messy(fixture('university')));
    const { entities, relationships } = after.model;
    for (const element of [...entities, ...relationships]) {
      const position = after.layout.positions[element.id];
      expect(Math.abs((position?.x ?? 0) % GRID_SIZE)).toBe(0);
      expect(Math.abs((position?.y ?? 0) % GRID_SIZE)).toBe(0);
    }
    const boxes = [...absoluteBoxes(after).values()];
    const minX = Math.min(...boxes.map((box) => box.center.x - box.size.width / 2));
    const minY = Math.min(...boxes.map((box) => box.center.y - box.size.height / 2));
    expect(Math.abs(minX - LAYOUT_MARGIN)).toBeLessThanOrEqual(GRID_SIZE / 2);
    expect(Math.abs(minY - LAYOUT_MARGIN)).toBeLessThanOrEqual(GRID_SIZE / 2);
  });

  it('keeps the superclass above its ISA triangle, and the subclasses below it', () => {
    const after = autoLayout(messy(fixture('zoo')));
    const boxes = absoluteBoxes(after);
    for (const spec of after.model.specializations) {
      const triangle = boxes.get(spec.id)?.center.y ?? 0;
      expect(boxes.get(spec.superId)?.center.y ?? Infinity).toBeLessThan(triangle);
      for (const subId of spec.subIds) {
        expect(boxes.get(subId)?.center.y ?? -Infinity).toBeGreaterThan(triangle);
      }
    }
  });

  it('puts each relationship diamond nearer its own entities than the rest', () => {
    const after = autoLayout(messy(fixture('bookstore')));
    const boxes = absoluteBoxes(after);
    const distance = (a: Id, b: Id): number => {
      const p = boxes.get(a)?.center ?? { x: 0, y: 0 };
      const q = boxes.get(b)?.center ?? { x: 0, y: 0 };
      return Math.hypot(p.x - q.x, p.y - q.y);
    };
    for (const relationship of after.model.relationships) {
      const own = new Set(relationship.ends.map((end) => end.entityId));
      const nearestOther = Math.min(
        ...after.model.entities
          .filter((entity) => !own.has(entity.id))
          .map((entity) => distance(relationship.id, entity.id)),
      );
      for (const entityId of own) {
        expect(distance(relationship.id, entityId)).toBeLessThan(nearestOther);
      }
    }
  });

  it('spreads out shapes that were all on the same spot', () => {
    let document = createEmptyDocument();
    for (const id of ['a', 'b', 'c', 'd']) {
      document = addEntity(document, { id, name: id.toUpperCase(), position: { x: 0, y: 0 } });
    }
    document = addRelationship(document, {
      id: 'r',
      name: 'links',
      entityIds: ['a', 'b'],
      position: { x: 0, y: 0 },
    });
    expect(overlaps(autoLayout(document))).toEqual([]);
  });

  it('keeps a self-relationship diamond beside its entity', () => {
    let document = createEmptyDocument();
    document = addEntity(document, { id: 'emp', name: 'EMPLOYEE', position: { x: 0, y: 0 } });
    document = addRelationship(document, {
      id: 'sup',
      name: 'supervises',
      entityIds: ['emp', 'emp'],
      position: { x: 0, y: 0 },
    });
    const after = autoLayout(document);
    expect(overlaps(after)).toEqual([]);
    const boxes = absoluteBoxes(after);
    const emp = boxes.get('emp')?.center ?? { x: 0, y: 0 };
    const sup = boxes.get('sup')?.center ?? { x: 0, y: 0 };
    expect(Math.hypot(emp.x - sup.x, emp.y - sup.y)).toBeLessThan(300);
  });
});
