// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReactFlowProvider } from '@xyflow/react';
import { installReactFlowEnvironment } from './reactFlowEnvironment';
import { ANCHOR_HANDLE_ID } from '../nodes/AnchorHandle';
import { Canvas } from '../Canvas';
import { Notice } from '../../ui/Notice';
import { createEmptyDocument } from '../../model/operations';
import { resetIdGenerator, sequentialIdGenerator, setIdGenerator } from '../../model/ids';
import { useDocumentStore } from '../../store/documentStore';
import { useUiStore } from '../../store/uiStore';

installReactFlowEnvironment();

/**
 * The canvas restores and writes the autosave, and jsdom has no IndexedDB. An
 * empty store keeps every test starting from the document it sets up.
 */
vi.mock('idb-keyval', () => ({
  get: () => Promise.resolve(undefined),
  set: () => Promise.resolve(),
  del: () => Promise.resolve(),
}));

const model = (): ReturnType<typeof useDocumentStore.getState>['document']['model'] =>
  useDocumentStore.getState().document.model;

/** Selects elements the way a click would, but without React Flow's pointer machinery. */
function select(ids: string[]): void {
  act(() => {
    useUiStore.getState().setSelectedIds(ids);
  });
}

/**
 * Clicks a shape by its name.
 *
 * A plain click rather than a full pointer sequence: React Flow's `onNodeClick`
 * is an ordinary React click handler, while a synthesized mousedown reaches
 * d3-drag, which dereferences `event.view` -- null in jsdom. That is a jsdom
 * gap, not app behaviour, so the test routes around it.
 */
function clickShape(name: string): void {
  fireEvent.click(screen.getByText(name));
}

function renderCanvas() {
  return render(
    <ReactFlowProvider>
      <Canvas />
      <Notice />
    </ReactFlowProvider>,
  );
}

describe('Canvas interactions', () => {
  beforeEach(() => {
    setIdGenerator(sequentialIdGenerator('n'));
    useDocumentStore.setState({ document: createEmptyDocument() });
    useDocumentStore.temporal.getState().clear();
    useUiStore.setState({
      selectedIds: [],
      renamingId: null,
      relationshipMode: { active: false, firstEntityId: null },
      notice: null,
      snapToGrid: true,
    });
    return () => {
      resetIdGenerator();
    };
  });

  it('creates an entity with the E shortcut and opens it for renaming', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');

    expect(model().entities).toHaveLength(1);
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveFocus();
  });

  it('puts a second entity beside the first instead of on top of it', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOK{Enter}');
    await user.keyboard('e');
    await user.keyboard('AUTHOR{Enter}');

    const [first, second] = model().entities;
    const positions = useDocumentStore.getState().document.layout.positions;
    const a = positions[first?.id ?? ''];
    const b = positions[second?.id ?? ''];
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toEqual(b);
  });

  it('names a new entity when the student presses Enter', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOK{Enter}');

    await waitFor(() => {
      expect(model().entities[0]?.name).toBe('BOOK');
    });
  });

  it('leaves a new entity unnamed on Escape, rather than deleting it', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('{Escape}');

    expect(model().entities).toHaveLength(1);
    expect(model().entities[0]?.name).toBe('');
  });

  it('does not fire the E shortcut while the student is typing a name', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOKSTORE');

    expect(model().entities).toHaveLength(1);
  });

  it('adds an attribute to the selected entity with A', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOK{Enter}');
    const entityId = model().entities[0]?.id ?? '';
    select([entityId]);

    await user.keyboard('a');

    expect(model().attributes).toHaveLength(1);
    expect(model().attributes[0]?.ownerId).toBe(entityId);
  });

  it('explains why A did nothing when no owner is selected', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('a');

    expect(await screen.findByRole('status')).toHaveTextContent(/select one entity/i);
    expect(model().attributes).toHaveLength(0);
  });

  describe('attribute parts', () => {
    /** An entity with one attribute, made composite or left simple. */
    function attributeOnEntity(shape: 'simple' | 'composite'): string {
      const store = useDocumentStore.getState();
      let attributeId = '';
      act(() => {
        const entityId = store.addEntityAt({ x: 0, y: 0 });
        attributeId = store.addAttributeTo(entityId);
        store.setAttributeShape(attributeId, shape);
      });
      return attributeId;
    }

    it('adds a part to the selected composite attribute with A', async () => {
      const user = userEvent.setup();
      renderCanvas();
      const compositeId = attributeOnEntity('composite');
      select([compositeId]);

      await user.keyboard('a');

      expect(model().attributes).toHaveLength(2);
      expect(model().attributes[1]?.ownerId).toBe(compositeId);
    });

    it('refuses a part on a simple attribute instead of making it composite', async () => {
      const user = userEvent.setup();
      renderCanvas();
      const simpleId = attributeOnEntity('simple');
      select([simpleId]);

      await user.keyboard('a');

      expect(await screen.findByRole('status')).toHaveTextContent(/make it composite first/i);
      expect(model().attributes).toHaveLength(1);
      expect(model().attributes[0]?.shape).toBe('simple');
    });

    it('enables Add attribute only for owners that can take one', () => {
      renderCanvas();
      const button = screen.getByRole('button', { name: /add attribute \(A\)/i });
      const simpleId = attributeOnEntity('simple');
      const compositeId = attributeOnEntity('composite');
      const entityId = model().entities[0]?.id ?? '';

      select([entityId]);
      expect(button).toBeEnabled();
      select([simpleId]);
      expect(button).toBeDisabled();
      select([compositeId]);
      expect(button).toBeEnabled();
    });
  });

  it('creates a self-relationship when the same entity is picked twice', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('EMPLOYEE{Enter}');

    await user.keyboard('r');
    clickShape('EMPLOYEE');
    expect(await screen.findByRole('status')).toHaveTextContent(/same one again/i);
    clickShape('EMPLOYEE');

    const [relationship] = model().relationships;
    const entityId = model().entities[0]?.id;
    expect(relationship?.ends.map((end) => end.entityId)).toEqual([entityId, entityId]);
    expect(useUiStore.getState().relationshipMode.active).toBe(false);
    // Opened for naming, like any new relationship.
    expect(useUiStore.getState().renamingId).toBe(relationship?.id);

    // The diamond sits beside the entity, not buried under it.
    const { positions } = useDocumentStore.getState().document.layout;
    expect(positions[relationship?.id ?? '']?.x).toBeGreaterThan(positions[entityId ?? '']?.x ?? 0);
  });

  it('creates a relationship between two entities picked in relationship mode', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOK{Enter}');
    await user.keyboard('e');
    await user.keyboard('AUTHOR{Enter}');

    await user.keyboard('r');
    clickShape('BOOK');
    clickShape('AUTHOR');

    await waitFor(() => {
      expect(model().relationships).toHaveLength(1);
    });
    expect(model().relationships[0]?.ends.map((end) => end.cardinality)).toEqual([null, null]);
    expect(useUiStore.getState().relationshipMode.active).toBe(false);
  });

  it('deletes the selection with Delete, cascading to attributes', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOK{Enter}');
    const entityId = model().entities[0]?.id ?? '';
    select([entityId]);
    await user.keyboard('a');
    await user.keyboard('{Enter}');

    select([entityId]);
    await user.keyboard('{Delete}');

    await waitFor(() => {
      expect(model().entities).toHaveLength(0);
    });
    expect(model().attributes).toHaveLength(0);
  });

  it('toggles relationship mode off again with R', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('r');
    expect(useUiStore.getState().relationshipMode.active).toBe(true);
    await user.keyboard('r');
    expect(useUiStore.getState().relationshipMode.active).toBe(false);
  });

  it('disables the attribute and delete buttons until something is selected', () => {
    renderCanvas();

    expect(screen.getByRole('button', { name: /add attribute/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /delete selection/i })).toBeDisabled();
  });

  it('gives every shape the anchor handle that edges resolve to', async () => {
    const user = userEvent.setup();
    const { container } = renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOK{Enter}');

    await waitFor(() => {
      expect(
        container.querySelectorAll(`[data-handleid="${ANCHOR_HANDLE_ID}"]`).length,
      ).toBeGreaterThan(0);
    });
  });

  it('labels every toolbar button with its shortcut', () => {
    renderCanvas();

    expect(screen.getByRole('button', { name: /new entity \(E\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add attribute \(A\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /relationship \(R\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /isa \(I\)/i })).toBeInTheDocument();
  });

  describe('ISA from the selection', () => {
    /** Three entities, PERSON drawn above the other two. */
    function threeEntities(): [string, string, string] {
      const store = useDocumentStore.getState();
      let ids: [string, string, string] = ['', '', ''];
      act(() => {
        const student = store.addEntityAt({ x: 0, y: 200 });
        const person = store.addEntityAt({ x: 100, y: 0 });
        const teacher = store.addEntityAt({ x: 200, y: 200 });
        ids = [student, person, teacher];
      });
      return ids;
    }

    it('splits the topmost selected entity into the others with I', async () => {
      const user = userEvent.setup();
      renderCanvas();
      const [student, person, teacher] = threeEntities();
      select([student, person, teacher]);

      await user.keyboard('i');

      const [spec] = model().specializations;
      expect(spec?.superId).toBe(person);
      expect(spec?.subIds).toEqual([student, teacher]);
      expect(useUiStore.getState().selectedIds).toEqual([spec?.id]);
    });

    it('enables the ISA button only for two or more entities', async () => {
      const user = userEvent.setup();
      renderCanvas();
      const button = screen.getByRole('button', { name: /isa \(I\)/i });
      const [student, person, teacher] = threeEntities();

      expect(button).toBeDisabled();
      select([person]);
      expect(button).toBeDisabled();
      select([student, person]);
      expect(button).toBeEnabled();
      select([student, person, teacher]);
      expect(button).toBeEnabled();

      await user.click(button);
      expect(model().specializations).toHaveLength(1);
    });

    it('explains why I did nothing when too little is selected', async () => {
      const user = userEvent.setup();
      renderCanvas();

      await user.keyboard('i');

      expect(model().specializations).toHaveLength(0);
      expect(await screen.findByText(/select the superclass/i)).toBeInTheDocument();
    });
  });

  it('undoes one action at a time with Ctrl+Z', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOK{Enter}');
    await user.keyboard('e');
    await user.keyboard('AUTHOR{Enter}');

    // Creating and naming are two decisions, so they are two entries
    // (SPEC.md §5: "Renaming records on confirm").
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(model().entities.map((entity) => entity.name)).toEqual(['BOOK', '']);
    });

    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(model().entities.map((entity) => entity.name)).toEqual(['BOOK']);
    });

    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(model().entities.map((entity) => entity.name)).toEqual(['']);
    });
  });

  it('redoes with Ctrl+Shift+Z and with Ctrl+Y', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOK{Enter}');

    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(model().entities[0]?.name).toBe('');
    });

    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    await waitFor(() => {
      expect(model().entities[0]?.name).toBe('BOOK');
    });

    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(model().entities[0]?.name).toBe('');
    });

    await user.keyboard('{Control>}y{/Control}');
    await waitFor(() => {
      expect(model().entities[0]?.name).toBe('BOOK');
    });
  });

  it('undoes a rename back to the previous name, not off the element', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOK{Enter}');
    await waitFor(() => {
      expect(model().entities[0]?.name).toBe('BOOK');
    });

    await user.keyboard('{Control>}z{/Control}');

    await waitFor(() => {
      expect(model().entities[0]?.name).toBe('');
    });
    expect(model().entities).toHaveLength(1);
  });

  it('leaves Ctrl+Z to the text field while a name is being typed', async () => {
    const user = userEvent.setup();
    renderCanvas();

    await user.keyboard('e');
    await user.keyboard('BOOK');
    await user.keyboard('{Control>}z{/Control}');

    // The entity is still there: the shortcut did not reach the diagram.
    expect(model().entities).toHaveLength(1);
  });

  it('clears a selection that undo removed', async () => {
    const user = userEvent.setup();
    renderCanvas();

    // Escape leaves the entity unnamed, so its creation is the only entry and
    // a single undo takes the selected element away.
    await user.keyboard('e');
    await user.keyboard('{Escape}');
    select([model().entities[0]?.id ?? '']);
    expect(useUiStore.getState().selectedIds).toHaveLength(1);

    await user.keyboard('{Control>}z{/Control}');

    await waitFor(() => {
      expect(model().entities).toHaveLength(0);
    });
    expect(useUiStore.getState().selectedIds).toEqual([]);
  });

  it('undoes and redoes from the toolbar, disabling each end of the timeline', async () => {
    const user = userEvent.setup();
    renderCanvas();

    const undoButton = screen.getByRole('button', { name: /undo/i });
    const redoButton = screen.getByRole('button', { name: /redo/i });
    expect(undoButton).toBeDisabled();
    expect(redoButton).toBeDisabled();

    await user.keyboard('e');
    await user.keyboard('BOOK{Enter}');
    await waitFor(() => {
      expect(undoButton).toBeEnabled();
    });

    await user.click(undoButton);
    await waitFor(() => {
      expect(model().entities[0]?.name).toBe('');
    });

    expect(redoButton).toBeEnabled();

    await user.click(redoButton);
    await waitFor(() => {
      expect(model().entities[0]?.name).toBe('BOOK');
    });
  });

  it('labels the undo and redo buttons with their shortcuts', () => {
    renderCanvas();

    expect(screen.getByRole('button', { name: /undo \(Ctrl\+Z\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /redo \(Ctrl\+Shift\+Z\)/i })).toBeInTheDocument();
  });

  it('records the snap-to-grid preference outside the undo history', async () => {
    const user = userEvent.setup();
    renderCanvas();

    const before = useDocumentStore.temporal.getState().pastStates.length;
    await user.click(screen.getByRole('checkbox', { name: /snap to grid/i }));

    expect(useUiStore.getState().snapToGrid).toBe(false);
    expect(useDocumentStore.temporal.getState().pastStates).toHaveLength(before);
  });
});
