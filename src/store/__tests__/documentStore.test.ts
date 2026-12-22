import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetIdGenerator, sequentialIdGenerator, setIdGenerator } from '../../model/ids';
import { createEmptyDocument } from '../../model/operations';
import {
  findAttribute,
  findEntity,
  findRelationship,
  findSpecialization,
} from '../../model/queries';
import { loadDocument, useDocumentStore } from '../documentStore';
import type { Id } from '../../model/types';

function reset(): void {
  useDocumentStore.setState({ document: createEmptyDocument() });
  useDocumentStore.temporal.getState().clear();
}

const store = (): ReturnType<typeof useDocumentStore.getState> => useDocumentStore.getState();
const pastLength = (): number => useDocumentStore.temporal.getState().pastStates.length;

describe('documentStore', () => {
  beforeEach(() => {
    setIdGenerator(sequentialIdGenerator('x'));
    reset();
  });

  afterEach(() => {
    resetIdGenerator();
  });

  it('adds an entity and returns its id', () => {
    const id = store().addEntityAt({ x: 10, y: 20 });
    expect(findEntity(store().document.model, id)?.name).toBe('');
    expect(store().document.layout.positions[id]).toEqual({ x: 10, y: 20 });
  });

  it('creates new elements unnamed, for the validator to flag', () => {
    const id = store().addEntityAt({ x: 0, y: 0 });
    expect(findEntity(store().document.model, id)?.name).toBe('');
  });

  it('places a new attribute automatically without touching the model elsewhere', () => {
    const owner = store().addEntityAt({ x: 0, y: 0 });
    const before = store().document.model.entities;
    const attributeId = store().addAttributeTo(owner);

    expect(findAttribute(store().document.model, attributeId)?.ownerId).toBe(owner);
    expect(store().document.layout.positions[attributeId]).toBeDefined();
    expect(store().document.model.entities).toEqual(before);
  });

  it('switches the notation as one undoable step, and ignores a switch to the same one', () => {
    const before = useDocumentStore.temporal.getState().pastStates.length;
    store().setNotation('classic');
    expect(useDocumentStore.temporal.getState().pastStates).toHaveLength(before);

    store().setNotation('min-max');
    expect(store().document.notation).toBe('min-max');
    expect(useDocumentStore.temporal.getState().pastStates).toHaveLength(before + 1);

    useDocumentStore.temporal.getState().undo();
    expect(store().document.notation).toBe('classic');
  });

  it('creates a relationship with both cardinalities undecided', () => {
    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 400, y: 0 });
    const id = store().addRelationshipBetween([a, b], { x: 200, y: 0 });

    expect(findRelationship(store().document.model, id)?.ends).toEqual([
      { entityId: a, cardinality: null, participation: 'partial', minMax: null, role: null },
      { entityId: b, cardinality: null, participation: 'partial', minMax: null, role: null },
    ]);
  });

  it('cycles a cardinality through 1, N, M', () => {
    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 400, y: 0 });
    const id = store().addRelationshipBetween([a, b], { x: 200, y: 0 });
    const valueAt = (): string | null =>
      findRelationship(store().document.model, id)?.ends[0]?.cardinality ?? null;

    store().cycleCardinality(id, 0);
    expect(valueAt()).toBe('1');
    store().cycleCardinality(id, 0);
    expect(valueAt()).toBe('N');
    store().cycleCardinality(id, 0);
    expect(valueAt()).toBe('M');
    store().cycleCardinality(id, 0);
    expect(valueAt()).toBe('1');
  });

  it('can clear a cardinality, which only the Inspector offers', () => {
    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 400, y: 0 });
    const id = store().addRelationshipBetween([a, b], { x: 200, y: 0 });
    store().setCardinality(id, 1, 'M');
    store().setCardinality(id, 1, null);
    expect(findRelationship(store().document.model, id)?.ends[1]?.cardinality).toBeNull();
  });

  it('ignores cycling on a relationship that is gone', () => {
    expect(() => {
      store().cycleCardinality('ghost', 0);
    }).not.toThrow();
  });

  it('renames an element', () => {
    const id = store().addEntityAt({ x: 0, y: 0 });
    store().rename(id, 'BOOK');
    expect(findEntity(store().document.model, id)?.name).toBe('BOOK');
  });

  it('cascades a delete through relationships and attributes', () => {
    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 400, y: 0 });
    store().addRelationshipBetween([a, b], { x: 200, y: 0 });
    store().addAttributeTo(a);

    store().remove([a]);

    expect(store().document.model.entities.map((entity) => entity.id)).toEqual([b]);
    expect(store().document.model.relationships).toEqual([]);
    expect(store().document.model.attributes).toEqual([]);
  });
});

describe('documentStore undo history', () => {
  beforeEach(() => {
    setIdGenerator(sequentialIdGenerator('h'));
    reset();
  });

  afterEach(() => {
    resetIdGenerator();
  });

  it('records one entry per user action', () => {
    store().addEntityAt({ x: 0, y: 0 });
    expect(pastLength()).toBe(1);
    store().addEntityAt({ x: 100, y: 0 });
    expect(pastLength()).toBe(2);
  });

  it('records one entry for Tidy up, and none when there is nothing to tidy', () => {
    store().tidyUp();
    expect(pastLength()).toBe(0);

    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 0, y: 0 });
    store().addRelationshipBetween([a, b], { x: 0, y: 0 });
    store().addAttributeTo(a);
    const before = pastLength();
    const positions = store().document.layout.positions;

    store().tidyUp();
    expect(pastLength()).toBe(before + 1);
    expect(store().document.layout.positions).not.toEqual(positions);

    useDocumentStore.temporal.getState().undo();
    expect(store().document.layout.positions).toEqual(positions);
  });

  it('records one entry for a whole drag, however many elements moved', () => {
    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 100, y: 0 });
    const before = pastLength();

    store().moveMany([
      { id: a, position: { x: 40, y: 40 } },
      { id: b, position: { x: 140, y: 40 } },
    ]);

    expect(pastLength()).toBe(before + 1);
  });

  it('records nothing for a drag that moved nothing', () => {
    store().addEntityAt({ x: 0, y: 0 });
    const before = pastLength();
    store().moveMany([]);
    expect(pastLength()).toBe(before);
  });

  it('records one entry for a cascading delete', () => {
    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 400, y: 0 });
    store().addRelationshipBetween([a, b], { x: 200, y: 0 });
    store().addAttributeTo(a);
    const before = pastLength();

    store().remove([a]);

    expect(pastLength()).toBe(before + 1);
  });

  it('restores the whole cascade on undo', () => {
    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 400, y: 0 });
    store().addRelationshipBetween([a, b], { x: 200, y: 0 });
    store().remove([a]);

    useDocumentStore.temporal.getState().undo();

    expect(store().document.model.entities).toHaveLength(2);
    expect(store().document.model.relationships).toHaveLength(1);
  });
});

describe('documentStore undo and redo', () => {
  beforeEach(() => {
    setIdGenerator(sequentialIdGenerator('u'));
    reset();
  });

  afterEach(() => {
    resetIdGenerator();
  });

  const temporal = (): ReturnType<typeof useDocumentStore.temporal.getState> =>
    useDocumentStore.temporal.getState();

  it('walks back one action at a time', () => {
    store().addEntityAt({ x: 0, y: 0 });
    store().addEntityAt({ x: 100, y: 0 });
    expect(store().document.model.entities).toHaveLength(2);

    temporal().undo();
    expect(store().document.model.entities).toHaveLength(1);
    temporal().undo();
    expect(store().document.model.entities).toHaveLength(0);
  });

  it('redoes what it undid', () => {
    const id = store().addEntityAt({ x: 0, y: 0 });
    store().rename(id, 'BOOK');

    temporal().undo();
    expect(findEntity(store().document.model, id)?.name).toBe('');
    temporal().redo();
    expect(findEntity(store().document.model, id)?.name).toBe('BOOK');
  });

  it('restores positions, because layout is part of the document', () => {
    const id = store().addEntityAt({ x: 0, y: 0 });
    store().moveMany([{ id, position: { x: 500, y: 500 } }]);

    temporal().undo();

    expect(store().document.layout.positions[id]).toEqual({ x: 0, y: 0 });
  });

  it('drops the redo branch once a new action is taken', () => {
    store().addEntityAt({ x: 0, y: 0 });
    store().addEntityAt({ x: 100, y: 0 });
    temporal().undo();
    expect(temporal().futureStates).toHaveLength(1);

    store().addEntityAt({ x: 200, y: 0 });

    expect(temporal().futureStates).toHaveLength(0);
  });

  it('does nothing when there is nothing to undo', () => {
    expect(() => {
      temporal().undo();
    }).not.toThrow();
    expect(store().document.model.entities).toHaveLength(0);
  });

  it('records nothing when a rename confirms the same name', () => {
    const id = store().addEntityAt({ x: 0, y: 0 });
    store().rename(id, 'BOOK');
    const before = pastLength();

    store().rename(id, 'BOOK');

    expect(pastLength()).toBe(before);
  });

  it('ignores a rename of an element that undo has already removed', () => {
    const id = store().addEntityAt({ x: 0, y: 0 });
    temporal().undo();

    expect(() => {
      store().rename(id, 'BOOK');
    }).not.toThrow();
    expect(store().document.model.entities).toHaveLength(0);
  });

  it('records nothing for a drag that ends where it started', () => {
    const id = store().addEntityAt({ x: 40, y: 60 });
    const before = pastLength();

    store().moveMany([{ id, position: { x: 40, y: 60 } }]);

    expect(pastLength()).toBe(before);
  });

  it('records a drag that moved only one of several elements', () => {
    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 100, y: 0 });
    const before = pastLength();

    store().moveMany([
      { id: a, position: { x: 0, y: 0 } },
      { id: b, position: { x: 180, y: 0 } },
    ]);

    expect(pastLength()).toBe(before + 1);
    expect(store().document.layout.positions[b]).toEqual({ x: 180, y: 0 });
  });

  it('records nothing when a cardinality is set to the value it already has', () => {
    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 400, y: 0 });
    const id = store().addRelationshipBetween([a, b], { x: 200, y: 0 });
    store().setCardinality(id, 0, 'N');
    const before = pastLength();

    store().setCardinality(id, 0, 'N');

    expect(pastLength()).toBe(before);
  });

  it('keeps one entry per cardinality click', () => {
    const a = store().addEntityAt({ x: 0, y: 0 });
    const b = store().addEntityAt({ x: 400, y: 0 });
    const id = store().addRelationshipBetween([a, b], { x: 200, y: 0 });
    const before = pastLength();

    store().cycleCardinality(id, 0);
    store().cycleCardinality(id, 0);

    expect(pastLength()).toBe(before + 2);
  });
});

describe('documentStore setTitle', () => {
  beforeEach(() => {
    reset();
  });

  it('renames the diagram as one undo step', () => {
    store().setTitle('University');
    expect(store().document.title).toBe('University');
    expect(pastLength()).toBe(1);
  });

  it('records nothing when the title is unchanged', () => {
    store().setTitle(store().document.title);
    expect(pastLength()).toBe(0);
  });
});

describe('specialization actions', () => {
  /** PERSON above, STUDENT and TEACHER below: the split parts of the zoo. */
  function three(): { person: string; student: string; teacher: string } {
    const person = store().addEntityAt({ x: 200, y: 0 });
    const student = store().addEntityAt({ x: 0, y: 300 });
    const teacher = store().addEntityAt({ x: 400, y: 300 });
    return { person, student, teacher };
  }

  it('builds a specialization from a chosen superclass and places its triangle', () => {
    const { person, student, teacher } = three();
    const isa = store().addSpecializationFrom(person, [student, teacher]);

    const spec = findSpecialization(store().document.model, isa);
    expect(spec).toMatchObject({ superId: person, subIds: [student, teacher] });
    expect(spec?.coverage).toBe('partial');
    expect(spec?.overlap).toBe('disjoint');
    expect(store().document.layout.positions[isa]).toBeDefined();
  });

  it('attaches and detaches subclasses as single undo steps', () => {
    const { person, student, teacher } = three();
    const advisor = store().addEntityAt({ x: 800, y: 300 });
    const isa = store().addSpecializationFrom(person, [student, teacher]);

    const before = pastLength();
    store().attachSpecializationSub(isa, advisor);
    expect(findSpecialization(store().document.model, isa)?.subIds).toEqual([
      student,
      teacher,
      advisor,
    ]);
    expect(pastLength()).toBe(before + 1);

    store().detachSpecializationSub(isa, advisor);
    expect(findSpecialization(store().document.model, isa)?.subIds).toEqual([student, teacher]);
    expect(pastLength()).toBe(before + 2);
  });

  it('refuses to detach the last subclass', () => {
    const { person, student } = three();
    const isa = store().addSpecializationFrom(person, [student]);
    expect(() => {
      store().detachSpecializationSub(isa, student);
    }).toThrow();
  });

  it('flips coverage and overlap as one undo step each', () => {
    const { person, student, teacher } = three();
    const isa = store().addSpecializationFrom(person, [student, teacher]);

    store().setSpecializationCoverage(isa, 'total');
    store().setSpecializationOverlap([isa], 'overlapping');
    const spec = findSpecialization(store().document.model, isa);
    expect(spec).toMatchObject({ coverage: 'total', overlap: 'overlapping' });
  });

  it('ignores renames aimed at a specialization instead of throwing', () => {
    const { person, student, teacher } = three();
    const isa = store().addSpecializationFrom(person, [student, teacher]);
    const before = pastLength();
    store().rename(isa, 'oops');
    expect(findSpecialization(store().document.model, isa)).toBeDefined();
    expect(pastLength()).toBe(before);
  });

  it('is one undo entry per specialization action', () => {
    const { person, student, teacher } = three();
    const before = pastLength();
    store().addSpecializationFrom(person, [student, teacher]);
    expect(pastLength()).toBe(before + 1);
  });
});

describe('loadDocument', () => {
  beforeEach(() => {
    setIdGenerator(sequentialIdGenerator('l'));
    reset();
  });

  afterEach(() => {
    resetIdGenerator();
  });

  it('opens a different diagram and ends the old timeline', () => {
    store().addEntityAt({ x: 0, y: 0 });
    expect(pastLength()).toBeGreaterThan(0);

    loadDocument(createEmptyDocument('Imported'));

    expect(store().document.title).toBe('Imported');
    expect(pastLength()).toBe(0);
    expect(useDocumentStore.temporal.getState().futureStates).toHaveLength(0);
  });
});

describe('documentStore role names', () => {
  beforeEach(() => {
    setIdGenerator(sequentialIdGenerator('r'));
    reset();
  });

  afterEach(() => {
    resetIdGenerator();
  });

  function selfRelationship(): Id {
    const entity = store().addEntityAt({ x: 0, y: 0 });
    return store().addRelationshipBetween([entity, entity], { x: 200, y: 0 });
  }

  const roleAt = (id: Id, index: number): string | null | undefined =>
    store().document.model.relationships.find((relationship) => relationship.id === id)?.ends[index]
      ?.role;

  it('stores a trimmed role name on one end only', () => {
    const id = selfRelationship();
    store().setEndRole(id, 0, '  supervisor ');
    expect(roleAt(id, 0)).toBe('supervisor');
    expect(roleAt(id, 1)).toBeNull();
  });

  it('removes the role when the name is emptied', () => {
    const id = selfRelationship();
    store().setEndRole(id, 1, 'supervisee');
    store().setEndRole(id, 1, '   ');
    expect(roleAt(id, 1)).toBeNull();
  });

  it('records one undo entry per change, and none for the same name again', () => {
    const id = selfRelationship();
    const before = pastLength();
    store().setEndRole(id, 0, 'supervisor');
    store().setEndRole(id, 0, 'supervisor ');
    store().setEndRole(id, 1, '');
    expect(pastLength()).toBe(before + 1);
  });

  it('ignores an end or relationship that is gone', () => {
    const id = selfRelationship();
    const before = store().document;
    store().setEndRole(id, 5, 'x');
    store().setEndRole('ghost', 0, 'x');
    expect(store().document).toBe(before);
  });
});
