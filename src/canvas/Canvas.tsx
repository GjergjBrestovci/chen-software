import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactElement } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  Panel,
  ReactFlow,
  useReactFlow,
} from '@xyflow/react';
import type { Connection, FinalConnectionState, NodeChange } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { containsPoint, shapeSizeFor } from '../geometry';
import { messages } from '../i18n/messages.en';
import { freeSpotFor } from '../layout/placement';
import { GRID_SIZE } from '../layout/types';
import { MIN_SPECIALIZATION_SUBS } from '../model/operations';
import { canAttachSub, canSpecialize } from '../model/queries';
import type { Id, Position } from '../model/types';
import { useDocumentStore } from '../store/documentStore';
import { useUiStore } from '../store/uiStore';
import { useAutosave, useRestoreAutosave } from '../store/useAutosave';
import { useFileActions } from '../store/useFileActions';
import { redo, undo, useCanRedo, useCanUndo } from '../store/useTemporal';
import { Toolbar } from '../ui/Toolbar';
import { AttributeNode } from './nodes/AttributeNode';
import { EntityNode } from './nodes/EntityNode';
import { RelationshipNode } from './nodes/RelationshipNode';
import { SpecializationNode } from './nodes/SpecializationNode';
import { ChenEdge } from './edges/ChenEdge';
import { decideConnect, decideConnectEnd } from './connections';
import type { ConnectionDecision } from './connections';
import { readNodeChanges, toMoves } from './nodeChanges';
import { besideEntity, buildScene, midpointBetween } from './scene';
import type { AppNode } from './scene';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { useUiReconciler } from './useUiReconciler';

const nodeTypes = {
  entity: EntityNode,
  relationship: RelationshipNode,
  attribute: AttributeNode,
  specialization: SpecializationNode,
};

const edgeTypes = { chen: ChenEdge };

/**
 * React Flow paints the grid with an SVG attribute, which cannot read a CSS
 * custom property, so the two themes are spelled out here. These are the only
 * colours in the app that live outside `styles/global.css`.
 */
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2.5;

/**
 * Zoom per unit of wheel delta, as a power of two. React Flow's own step is
 * 0.002 and only multiplied by 10 on macOS, which makes pinch and Ctrl+wheel
 * sluggish elsewhere. Raise it to zoom faster.
 */
const ZOOM_SENSITIVITY = 0.01;
/** Caps one mouse-wheel notch (deltaY ~100) at about 1.4x, so it never jumps. */
const MAX_ZOOM_DELTA = 50;

const GRID_COLORS = {
  light: { fine: '#e4e7ec', coarse: '#d0d5dd' },
  dark: { fine: '#23272f', coarse: '#2c313a' },
} as const;

/** New shapes are created unnamed and go straight into rename mode (SPEC.md §5). */
const NEW_NAME = '';

/**
 * Whether A may hang a new attribute off `node`. A composite attribute owns its
 * parts; any other attribute is refused rather than made composite for the
 * student (SPEC.md §1, product rule 1).
 */
function canOwnAttribute(node: AppNode): boolean {
  return (
    node.type === 'entity' ||
    node.type === 'relationship' ||
    (node.type === 'attribute' && node.data.isComposite)
  );
}

export function Canvas(): ReactElement {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { screenToFlowPosition, getViewport, setViewport } = useReactFlow();

  const document = useDocumentStore((state) => state.document);
  const setNotation = useDocumentStore((state) => state.setNotation);
  const addEntityAt = useDocumentStore((state) => state.addEntityAt);
  const addAttributeTo = useDocumentStore((state) => state.addAttributeTo);
  const addRelationshipBetween = useDocumentStore((state) => state.addRelationshipBetween);
  const addSpecializationFrom = useDocumentStore((state) => state.addSpecializationFrom);
  const attachSpecializationSub = useDocumentStore((state) => state.attachSpecializationSub);
  const moveMany = useDocumentStore((state) => state.moveMany);
  const remove = useDocumentStore((state) => state.remove);

  const selectedIds = useUiStore((state) => state.selectedIds);
  const renamingId = useUiStore((state) => state.renamingId);
  const relationshipMode = useUiStore((state) => state.relationshipMode);
  const snapToGrid = useUiStore((state) => state.snapToGrid);
  const setSelectedIds = useUiStore((state) => state.setSelectedIds);
  const startRenaming = useUiStore((state) => state.startRenaming);
  const stopRenaming = useUiStore((state) => state.stopRenaming);
  const toggleRelationshipMode = useUiStore((state) => state.toggleRelationshipMode);
  const armRelationshipFrom = useUiStore((state) => state.armRelationshipFrom);
  const cancelRelationshipMode = useUiStore((state) => state.cancelRelationshipMode);
  const toggleSnapToGrid = useUiStore((state) => state.toggleSnapToGrid);
  const notify = useUiStore((state) => state.notify);
  const theme = useUiStore((state) => state.theme);
  const toggleTheme = useUiStore((state) => state.toggleTheme);
  const openExportDialog = useUiStore((state) => state.openExportDialog);
  const openSqlDialog = useUiStore((state) => state.openSqlDialog);

  const canUndo = useCanUndo();
  const canRedo = useCanRedo();
  const file = useFileActions();

  // Restore first, then start saving, so the empty starting document never
  // overwrites what is being restored.
  const restored = useRestoreAutosave();
  useAutosave(restored);

  // Undo can delete whatever is selected or being renamed out from under us.
  useUiReconciler(document);

  // Ctrl+wheel and trackpad pinch (which the browser reports as Ctrl+wheel)
  // zoom around the pointer. Captured before React Flow sees the event.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) {
      return;
    }
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const delta = Math.max(-MAX_ZOOM_DELTA, Math.min(MAX_ZOOM_DELTA, event.deltaY));
      const { x, y, zoom } = getViewport();
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * 2 ** (-delta * ZOOM_SENSITIVITY)));
      const rect = wrapper.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const scale = next / zoom;
      void setViewport({ x: px - (px - x) * scale, y: py - (py - y) * scale, zoom: next });
    };
    wrapper.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => {
      wrapper.removeEventListener('wheel', onWheel, { capture: true });
    };
  }, [getViewport, setViewport]);

  /**
   * Positions mid-drag. Kept out of the document on purpose: the store is only
   * written once, on drag stop, which is what makes a whole drag a single undo
   * entry (SPEC.md §5).
   */
  const [dragPositions, setDragPositions] = useState<Record<Id, Position>>({});

  const scene = useMemo(
    () => buildScene({ document, selectedIds, renamingId, dragPositions }),
    [document, selectedIds, renamingId, dragPositions],
  );

  const nodeById = useCallback(
    (id: Id): AppNode | undefined => scene.nodes.find((node) => node.id === id),
    [scene],
  );

  /**
   * Creates an entity centred on `point`, or at the nearest clear spot if
   * something is already there.
   */
  const createEntityAt = useCallback(
    (point: Position) => {
      const size = shapeSizeFor('rect', NEW_NAME);
      const centred = { x: point.x - size.width / 2, y: point.y - size.height / 2 };
      startRenaming(addEntityAt(freeSpotFor(document, centred, size)));
    },
    [addEntityAt, document, startRenaming],
  );

  const createRelationship = useCallback(
    (firstId: Id, secondId: Id) => {
      const position =
        firstId === secondId
          ? freeSpotFor(
              document,
              besideEntity(scene.boxes, firstId, NEW_NAME),
              shapeSizeFor('diamond', NEW_NAME),
            )
          : midpointBetween(scene.boxes, firstId, secondId, NEW_NAME);
      startRenaming(addRelationshipBetween([firstId, secondId], position));
    },
    [addRelationshipBetween, document, scene.boxes, startRenaming],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange<AppNode>[]) => {
      const { moved, selection } = readNodeChanges(changes, selectedIds);

      if (Object.keys(moved).length > 0) {
        setDragPositions((current) => ({ ...current, ...moved }));
      }
      if (selection) {
        setSelectedIds(selection);
      }
    },
    [selectedIds, setSelectedIds],
  );

  const onNodeDragStop = useCallback(() => {
    moveMany(toMoves(dragPositions));
    setDragPositions({});
  }, [dragPositions, moveMany]);

  const onNodeClick = useCallback(
    (_event: ReactMouseEvent, node: AppNode) => {
      if (!relationshipMode.active) {
        return;
      }
      if (node.type !== 'entity') {
        notify(messages.canvas.relationshipNeedsEntities);
        return;
      }
      if (relationshipMode.firstEntityId === null) {
        armRelationshipFrom(node.id);
        notify(messages.canvas.pickSecondEntity);
        return;
      }
      // Picking the first entity again makes a self-relationship.
      createRelationship(relationshipMode.firstEntityId, node.id);
      cancelRelationshipMode();
    },
    [armRelationshipFrom, cancelRelationshipMode, createRelationship, notify, relationshipMode],
  );

  const onNodeDoubleClick = useCallback(
    (event: ReactMouseEvent, node: AppNode) => {
      event.stopPropagation();
      if (node.type === 'specialization') {
        // The triangle is drawn with the fixed word ISA; there is nothing to rename.
        return;
      }
      startRenaming(node.id);
    },
    [startRenaming],
  );

  const kindOf = useCallback((id: Id) => nodeById(id)?.type, [nodeById]);

  const applyConnection = useCallback(
    (decision: ConnectionDecision) => {
      switch (decision.kind) {
        case 'create':
          createRelationship(decision.source, decision.target);
          break;
        case 'attach':
          // The pure decision knows the shapes; only the model knows whether
          // this entity is free to join. The UI guards before the operation.
          if (canAttachSub(document.model, decision.specId, decision.entityId)) {
            attachSpecializationSub(decision.specId, decision.entityId);
          } else {
            notify(messages.canvas.attachUnfit);
          }
          break;
        case 'reject':
          notify(
            decision.reason === 'self'
              ? messages.canvas.selfRelationshipByDrag
              : messages.canvas.relationshipNeedsEntities,
          );
          break;
        case 'ignore':
          break;
      }
    },
    [attachSpecializationSub, createRelationship, document.model, notify],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      applyConnection(
        decideConnect({
          relationshipModeActive: relationshipMode.active,
          source: connection.source,
          target: connection.target,
          kindOf,
        }),
      );
    },
    [applyConnection, kindOf, relationshipMode.active],
  );

  /**
   * The entity or specialization under a screen point, tested against the
   * boxes this scene already computed rather than by poking at the DOM.
   * `decideConnectEnd` sorts out which of the two was found.
   */
  const entityAt = useCallback(
    (clientX: number, clientY: number): Id | undefined => {
      const point = screenToFlowPosition({ x: clientX, y: clientY });
      for (const node of scene.nodes) {
        if (node.type !== 'entity' && node.type !== 'specialization') {
          continue;
        }
        const box = scene.boxes.get(node.id);
        if (box && containsPoint(box, point)) {
          return node.id;
        }
      }
      return undefined;
    },
    [scene, screenToFlowPosition],
  );

  /**
   * Finishes a connection that was released over an entity rather than over one
   * of its handles.
   *
   * SPEC.md §5 says dragging onto another *entity* creates a relationship, but
   * React Flow only completes a connection within `connectionRadius` of a
   * handle, which is a few pixels at the edge of the shape. Releasing over the
   * middle of a table did nothing at all. The same sweep lets a drop onto a
   * specialization triangle attach the entity instead.
   */
  const onConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, connectionState: FinalConnectionState) => {
      const point = 'changedTouches' in event ? event.changedTouches[0] : event;
      applyConnection(
        decideConnectEnd({
          relationshipModeActive: relationshipMode.active,
          handledByHandle: connectionState.isValid === true,
          source: connectionState.fromNode?.id,
          target: point ? entityAt(point.clientX, point.clientY) : undefined,
          kindOf,
        }),
      );
    },
    [applyConnection, entityAt, kindOf, relationshipMode.active],
  );

  const onPaneDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (
        !(event.target instanceof Element) ||
        !event.target.classList.contains('react-flow__pane')
      ) {
        return;
      }
      createEntityAt(screenToFlowPosition({ x: event.clientX, y: event.clientY }));
    },
    [createEntityAt, screenToFlowPosition],
  );

  const viewportCenter = useCallback((): Position => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect) {
      return { x: 0, y: 0 };
    }
    return screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  }, [screenToFlowPosition]);

  const addAttributeToSelection = useCallback(() => {
    const [onlyId, ...rest] = selectedIds;
    const owner = onlyId === undefined ? undefined : nodeById(onlyId);
    if (rest.length > 0 || !owner) {
      notify(messages.canvas.attributeNeedsOwner);
      return;
    }
    if (!canOwnAttribute(owner)) {
      notify(messages.canvas.attributeNotComposite);
      return;
    }
    startRenaming(addAttributeTo(owner.id));
  }, [addAttributeTo, nodeById, notify, selectedIds, startRenaming]);

  /**
   * The selected entities when they are enough for an ISA and nothing else is
   * selected: one superclass plus the minimum of subclasses.
   */
  const isaCandidates = useMemo((): Id[] | undefined => {
    const enough = selectedIds.length >= MIN_SPECIALIZATION_SUBS + 1;
    return enough && selectedIds.every((id) => nodeById(id)?.type === 'entity')
      ? selectedIds
      : undefined;
  }, [nodeById, selectedIds]);

  /**
   * Splits the topmost selected entity into the rest. A triangle hangs below
   * its superclass, so the one drawn highest is the one the student means; the
   * selection menu still offers every other choice.
   */
  const addSpecializationToSelection = useCallback(() => {
    if (!isaCandidates) {
      notify(messages.canvas.isaNeedsEntities);
      return;
    }
    const top = (id: Id): number => scene.boxes.get(id)?.center.y ?? 0;
    const superId = isaCandidates.reduce((best, id) => (top(id) < top(best) ? id : best));
    const subIds = isaCandidates.filter((id) => id !== superId);
    if (!canSpecialize(document.model, superId, subIds)) {
      notify(messages.menu.specializationNotPossible);
      return;
    }
    // The new triangle takes the selection, so its own menu opens.
    setSelectedIds([addSpecializationFrom(superId, subIds)]);
  }, [addSpecializationFrom, document.model, isaCandidates, notify, scene.boxes, setSelectedIds]);

  const deleteSelection = useCallback(() => {
    if (selectedIds.length === 0) {
      return;
    }
    remove(selectedIds);
    setSelectedIds([]);
    stopRenaming();
  }, [remove, selectedIds, setSelectedIds, stopRenaming]);

  // Escape backs out one step: relationship mode first, then the selection.
  const onEscape = useCallback(() => {
    if (relationshipMode.active) {
      cancelRelationshipMode();
    } else {
      setSelectedIds([]);
    }
  }, [cancelRelationshipMode, relationshipMode.active, setSelectedIds]);

  useKeyboardShortcuts(
    useMemo(
      () => ({
        onNewEntity: () => {
          createEntityAt(viewportCenter());
        },
        onAddAttribute: addAttributeToSelection,
        onToggleRelationshipMode: toggleRelationshipMode,
        onAddSpecialization: addSpecializationToSelection,
        onDeleteSelection: deleteSelection,
        onUndo: undo,
        onRedo: redo,
        onSave: file.saveDiagram,
        onEscape,
      }),
      [
        addAttributeToSelection,
        addSpecializationToSelection,
        createEntityAt,
        deleteSelection,
        file.saveDiagram,
        onEscape,
        toggleRelationshipMode,
        viewportCenter,
      ],
    ),
  );

  const selectedOwner = selectedIds.length === 1 ? nodeById(selectedIds[0] ?? '') : undefined;

  return (
    <div
      className={relationshipMode.active ? 'chen-canvas is-linking' : 'chen-canvas'}
      ref={wrapperRef}
      onDoubleClick={onPaneDoubleClick}
    >
      <ReactFlow<AppNode>
        nodes={scene.nodes}
        edges={scene.edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStop={onNodeDragStop}
        onNodeClick={onNodeClick}
        onNodeDoubleClick={onNodeDoubleClick}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        connectionMode={ConnectionMode.Loose}
        // While relationship mode is armed, clicking a table is a pick, not the
        // start of a connection. Without this, one pair of clicks can complete
        // React Flow's click-to-connect *and* the pick, making two relationships.
        nodesConnectable={!relationshipMode.active}
        snapToGrid={snapToGrid}
        snapGrid={[GRID_SIZE, GRID_SIZE]}
        // Delete is handled by our own shortcut so it can be one undo entry.
        deleteKeyCode={null}
        multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
        selectionOnDrag
        panOnDrag={[1, 2]}
        // The wheel scrolls (Shift for sideways); Ctrl+wheel and pinch zoom.
        panOnScroll
        zoomOnScroll={false}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        fitView
        proOptions={{ hideAttribution: true }}
        aria-label={messages.canvas.label}
      >
        <Background
          variant={BackgroundVariant.Lines}
          gap={GRID_SIZE}
          color={GRID_COLORS[theme].fine}
        />
        <Background
          variant={BackgroundVariant.Lines}
          gap={GRID_SIZE * 5}
          color={GRID_COLORS[theme].coarse}
          id="coarse"
        />
        <Controls showInteractive={false} />
        <Panel position="top-left">
          <Toolbar
            onNewDiagram={file.newDiagram}
            onOpenDiagram={file.openDiagram}
            onSaveDiagram={file.saveDiagram}
            onExportPdf={openExportDialog}
            onExportSql={openSqlDialog}
            hasUnsavedChanges={file.hasUnsavedChanges}
            onNewEntity={() => {
              createEntityAt(viewportCenter());
            }}
            onAddAttribute={addAttributeToSelection}
            onToggleRelationshipMode={toggleRelationshipMode}
            onAddSpecialization={addSpecializationToSelection}
            onDeleteSelection={deleteSelection}
            onToggleSnap={toggleSnapToGrid}
            onToggleMinMax={() => {
              setNotation(document.notation === 'min-max' ? 'classic' : 'min-max');
            }}
            minMaxNotation={document.notation === 'min-max'}
            onToggleTheme={toggleTheme}
            theme={theme}
            onUndo={undo}
            onRedo={redo}
            relationshipModeActive={relationshipMode.active}
            snapToGrid={snapToGrid}
            canAddAttribute={selectedOwner !== undefined && canOwnAttribute(selectedOwner)}
            canAddSpecialization={isaCandidates !== undefined}
            canDelete={selectedIds.length > 0}
            canUndo={canUndo}
            canRedo={canRedo}
          />
        </Panel>
      </ReactFlow>
    </div>
  );
}
