import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactFlow, {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
  type NodeTypes,
  type ReactFlowInstance,
  type XYPosition,
} from 'reactflow';
import 'reactflow/dist/style.css';

import type { GraphModel, GraphNode } from './graph-model';
import { applyNodePositions } from './graph-model';
import { parseNodeId, type NodeType } from './node-id';

export type { NodeType } from './node-id';

/**
 * A02 — the corroboration canvas.
 *
 * A deliberately dumb renderer: it draws the filtered model it is given and
 * never invents, removes, or rewrites an edge. Node positions moved by the
 * operator are kept as a cosmetic overlay so a filter change does not scramble
 * the view, but the nodes and edges themselves always come from the model.
 */

export interface NetworkGraphProps {
  /** The same filtered model the page exports. */
  model: GraphModel;
  /** Composite React Flow node id (`claim-…`, `evidence-…`, `party-…`). */
  selectedNodeId?: string | null;
  onNodeClick?: (nodeId: string, nodeType: NodeType) => void;
  height?: string | number;
  showControls?: boolean;
  className?: string;
}

const STATUS_COLORS: Record<string, string> = {
  confirmed: '#00d4ff',
  probable: '#00ff9d',
  alleged: '#ffb800',
  contested: '#ff6b00',
  debunked: '#ff4757',
  unknown: '#6c7385',
};

const NODE_TYPE_COLORS: Record<NodeType, string> = {
  claim: '#00d4ff',
  evidence: '#00ff9d',
  party: '#a55eea',
};

interface CustomNodeData {
  label: string;
  nodeType: NodeType;
  status: string | null;
  connections: number;
}

/**
 * A node renders inert anchor handles purely so React Flow can compute edge
 * geometry: without a source and target handle bound, an edge is skipped. They
 * are not connectable (`nodesConnectable={false}`), so no edge can be authored
 * on the canvas.
 */
const CustomNode: React.FC<NodeProps<CustomNodeData>> = ({ data, selected }) => {
  const { label, nodeType, status, connections } = data;
  const typeColor = NODE_TYPE_COLORS[nodeType] ?? '#6c7385';
  const statusColor = status ? (STATUS_COLORS[status] ?? '#6c7385') : typeColor;

  return (
    <div
      className="network-node"
      data-node-type={nodeType}
      data-status={status ?? 'not_recorded'}
      style={{
        background: '#0a0a0a',
        border: `1px solid ${selected ? '#00d4ff' : statusColor}`,
        boxShadow: selected ? '0 0 0 2px #00d4ff40' : `0 0 10px ${statusColor}20`,
        borderRadius: '2px',
        padding: '8px 12px',
        minWidth: '120px',
        maxWidth: '180px',
      }}
    >
      <div className="flex items-center gap-2 mb-1">
        <div
          style={{ width: '8px', height: '8px', backgroundColor: statusColor, borderRadius: '1px' }}
        />
        <span
          style={{
            color: statusColor,
            fontSize: '10px',
            textTransform: 'uppercase',
            fontWeight: 600,
            letterSpacing: '0.5px',
          }}
        >
          {nodeType}
        </span>
      </div>
      <div
        style={{
          color: '#f0f2f5',
          fontSize: '12px',
          fontWeight: 500,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </div>
      <div style={{ color: '#9aa1b3', fontSize: '10px', marginTop: '4px' }}>
        {connections} {connections === 1 ? 'connection' : 'connections'}
      </div>
      {status === null && (
        <div style={{ color: '#6c7385', fontSize: '10px' }}>status not recorded</div>
      )}
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={false}
        style={{ opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, border: 0 }}
      />
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        style={{ opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, border: 0 }}
      />
    </div>
  );
};

const nodeTypes: NodeTypes = { custom: CustomNode };

const toFlowNode = (node: GraphNode, selectedNodeId: string | null): Node<CustomNodeData> => ({
  id: node.id,
  type: 'custom',
  position: node.position,
  selected: node.id === selectedNodeId,
  data: {
    label: node.label,
    nodeType: node.nodeType,
    status: node.status,
    connections: node.connections,
  },
});

const toFlowEdge = (edge: GraphModel['edges'][number]): Edge => ({
  id: edge.id,
  source: edge.source,
  target: edge.target,
  type: 'smoothstep',
  label: edge.label,
  animated: edge.animated,
  className: `network-edge network-edge--${edge.type}`,
  style: {
    stroke: edge.color,
    strokeWidth: 1,
    strokeDasharray: edge.dashed ? '5,5' : undefined,
  },
  markerEnd: { type: MarkerType.ArrowClosed, color: edge.color },
  data: {
    relation: edge.type,
    inferred: edge.inferred,
    diagnostic: edge.diagnostic,
  },
});

export const NetworkGraph: React.FC<NetworkGraphProps> = ({
  model,
  selectedNodeId = null,
  onNodeClick,
  height,
  showControls = true,
  className = '',
}) => {
  const [movedPositions, setMovedPositions] = useState<Record<string, XYPosition>>({});
  /**
   * Measured node sizes are kept here because the node array is derived from the
   * model on every render: without re-applying the measurement, React Flow would
   * drop the edge geometry after each filter change.
   */
  const [dimensions, setDimensions] = useState<Record<string, { width: number; height: number }>>({});
  const instanceRef = useRef<ReactFlowInstance | null>(null);

  const nodes = useMemo(
    () =>
      applyNodePositions(model, movedPositions).map((node) => {
        const flowNode = toFlowNode(node, selectedNodeId);
        const measured = dimensions[node.id];
        return measured ? { ...flowNode, ...measured } : flowNode;
      }),
    [model, movedPositions, selectedNodeId, dimensions]
  );

  const edges = useMemo(() => model.edges.map(toFlowEdge), [model]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const moved: Record<string, XYPosition> = {};
    const measured: Record<string, { width: number; height: number }> = {};
    for (const change of changes) {
      if (change.type === 'position' && change.position) {
        moved[change.id] = change.position;
      }
      if (change.type === 'dimensions' && change.dimensions) {
        measured[change.id] = change.dimensions;
      }
    }
    if (Object.keys(measured).length > 0) {
      setDimensions((previous) => ({ ...previous, ...measured }));
    }
    if (Object.keys(moved).length === 0) return;
    setMovedPositions((previous) => {
      // Forget positions for nodes that are no longer in view.
      const visible = new Set(model.nodes.map((node) => node.id));
      const next: Record<string, XYPosition> = {};
      for (const [id, position] of Object.entries({ ...previous, ...moved })) {
        if (visible.has(id)) next[id] = position;
      }
      return next;
    });
  }, [model.nodes]);

  const signature = model.nodes.map((node) => node.id).join('|');

  useEffect(() => {
    // Refit when the visible set changes; operator-moved positions are kept.
    instanceRef.current?.fitView({ padding: 0.2, duration: 0 });
  }, [signature]);

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      const parsed = parseNodeId(node.id);
      if (parsed && onNodeClick) onNodeClick(parsed.nodeId, parsed.nodeType);
    },
    [onNodeClick]
  );

  return (
    <div
      className={`network-canvas ${className}`.trim()}
      data-testid="network-canvas"
      style={height !== undefined ? { height } : undefined}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onNodeClick={handleNodeClick}
        onInit={(instance) => {
          instanceRef.current = instance;
          instance.fitView({ padding: 0.2, duration: 0 });
        }}
        nodeTypes={nodeTypes}
        nodesConnectable={false}
        edgesFocusable={false}
        fitView
        attributionPosition="bottom-left"
        style={{ backgroundColor: '#0a0a0a' }}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="#2d3340" />
        {showControls && <Controls />}
      </ReactFlow>
    </div>
  );
};

export default NetworkGraph;
