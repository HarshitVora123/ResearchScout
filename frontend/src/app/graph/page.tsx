'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  getGraphStats,
  getGraphVisualization,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
} from '@/lib/api';
import styles from './graph.module.css';

type Point = { x: number; y: number };

const TYPE_COLORS: Record<string, string> = {
  Opportunity: '#8b7cff',
  Organization: '#41c9b0',
  Topic: '#f0b45d',
  Skill: '#5da9f6',
  Researcher: '#ec78a8',
  Country: '#a7b36b',
};

const TYPE_ANCHORS: Record<string, Point> = {
  Opportunity: { x: 500, y: 330 },
  Organization: { x: 190, y: 225 },
  Topic: { x: 500, y: 105 },
  Skill: { x: 810, y: 225 },
  Researcher: { x: 250, y: 535 },
  Country: { x: 755, y: 520 },
};

function getNodeColor(type: string) {
  return TYPE_COLORS[type] || '#b8c2d6';
}

function layoutNodes(nodes: KnowledgeGraphNode[]) {
  const groups = new Map<string, KnowledgeGraphNode[]>();
  for (const node of nodes) {
    const group = groups.get(node.type) || [];
    group.push(node);
    groups.set(node.type, group);
  }

  const positions = new Map<string, Point>();
  for (const [type, group] of groups) {
    const anchor = TYPE_ANCHORS[type] || { x: 500, y: 330 };
    const radius = Math.min(155, 42 + Math.sqrt(group.length) * 24);
    group.forEach((node, index) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * index) / Math.max(group.length, 1);
      positions.set(node.id, {
        x: anchor.x + Math.cos(angle) * radius,
        y: anchor.y + Math.sin(angle) * radius,
      });
    });
  }
  return positions;
}

export default function KnowledgeGraphPage() {
  const [nodes, setNodes] = useState<KnowledgeGraphNode[]>([]);
  const [edges, setEdges] = useState<KnowledgeGraphEdge[]>([]);
  const [stats, setStats] = useState<{
    nodes: Record<string, number>;
    relationships: Record<string, number>;
  } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('All types');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [requestId, setRequestId] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    Promise.all([
        getGraphVisualization(80),
        getGraphStats(),
      ])
      .then(([graph, graphStats]) => {
        if (!isCurrent) return;
        setNodes(graph.nodes);
        setEdges(graph.edges);
        setStats(graphStats);
        setError(null);
        setSelectedId((current) =>
          current && graph.nodes.some((node) => node.id === current)
            ? current
            : graph.nodes[0]?.id || null,
        );
      })
      .catch((cause: unknown) => {
        if (isCurrent) {
          setError(cause instanceof Error ? cause.message : 'Could not load the knowledge graph.');
        }
      })
      .finally(() => {
        if (isCurrent) setLoading(false);
      });

    return () => {
      isCurrent = false;
    };
  }, [requestId]);

  function refreshGraph() {
    setError(null);
    setLoading(true);
    setRequestId((current) => current + 1);
  }

  const types = useMemo(
    () => ['All types', ...Array.from(new Set(nodes.map((node) => node.type))).sort()],
    [nodes],
  );
  const visibleNodes = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase();
    return nodes.filter((node) => {
      const matchesType = typeFilter === 'All types' || node.type === typeFilter;
      const matchesSearch =
        !normalizedSearch ||
        node.label.toLowerCase().includes(normalizedSearch) ||
        node.type.toLowerCase().includes(normalizedSearch);
      return matchesType && matchesSearch;
    });
  }, [nodes, search, typeFilter]);
  const positions = useMemo(() => layoutNodes(visibleNodes), [visibleNodes]);
  const visibleIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () => edges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target)),
    [edges, visibleIds],
  );
  const selectedNode = nodes.find((node) => node.id === selectedId) || null;
  const selectedConnections = selectedNode
    ? edges
        .filter((edge) => edge.source === selectedNode.id || edge.target === selectedNode.id)
        .map((edge) => {
          const connectedId = edge.source === selectedNode.id ? edge.target : edge.source;
          return {
            edge,
            node: nodes.find((node) => node.id === connectedId),
          };
        })
        .filter((connection) => connection.node)
    : [];
  const totalNodeCount = stats ? Object.values(stats.nodes).reduce((sum, count) => sum + count, 0) : 0;
  const totalEdgeCount = stats
    ? Object.values(stats.relationships).reduce((sum, count) => sum + count, 0)
    : 0;
  const opportunityCount = stats?.nodes.Opportunity || 0;

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>RESEARCHSCOUT / KNOWLEDGE GRAPH</p>
          <h1>Explore research connections</h1>
          <p className={styles.subtitle}>
            See how openings connect to institutions, topics, skills, and researchers.
          </p>
        </div>
        <button className="btn btn-secondary" onClick={refreshGraph} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh graph'}
        </button>
      </header>

      <section className={styles.metrics} aria-label="Knowledge graph totals">
        <Metric label="Graph nodes" value={totalNodeCount} />
        <Metric label="Connections" value={totalEdgeCount} />
        <Metric label="Opportunities" value={opportunityCount} />
        <Metric label="Shown in map" value={visibleNodes.length} />
      </section>

      {error && (
        <div className={styles.error} role="alert">
          <strong>Graph data could not be loaded.</strong>
          <span>{error}</span>
          <span>Check that the API and Neo4j are running, then refresh.</span>
        </div>
      )}

      <section className={styles.workspace}>
        <div className={styles.canvasCard}>
          <div className={styles.toolbar}>
            <label className={styles.searchLabel}>
              <span className={styles.srOnly}>Search graph entities</span>
              <input
                className="input"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search nodes…"
              />
            </label>
            <label className={styles.filterLabel}>
              <span className={styles.srOnly}>Filter graph node type</span>
              <select
                className="input"
                value={typeFilter}
                onChange={(event) => setTypeFilter(event.target.value)}
              >
                {types.map((type) => <option key={type}>{type}</option>)}
              </select>
            </label>
          </div>

          <div className={styles.canvas}>
            {loading && nodes.length === 0 ? (
              <div className={styles.emptyState}>Loading graph from Neo4j…</div>
            ) : visibleNodes.length === 0 ? (
              <div className={styles.emptyState}>
                <span className={styles.emptyIcon} aria-hidden="true">◎</span>
                <h2>{nodes.length === 0 ? 'No graph data yet' : 'No matching nodes'}</h2>
                <p>
                  {nodes.length === 0
                    ? 'Once opportunities are indexed, their connections will appear here. An admin can backfill saved opportunities from the pipeline API.'
                    : 'Try a different search or node type.'}
                </p>
              </div>
            ) : (
              <svg
                className={styles.graphSvg}
                viewBox="0 0 1000 660"
                role="img"
                aria-label={`Knowledge graph with ${visibleNodes.length} visible nodes and ${visibleEdges.length} connections`}
              >
                <defs>
                  <pattern id="graph-grid" width="32" height="32" patternUnits="userSpaceOnUse">
                    <circle cx="1" cy="1" r="1" fill="rgba(180,190,215,.12)" />
                  </pattern>
                </defs>
                <rect width="1000" height="660" fill="url(#graph-grid)" />
                <g className={styles.edges}>
                  {visibleEdges.map((edge, index) => {
                    const start = positions.get(edge.source);
                    const end = positions.get(edge.target);
                    if (!start || !end) return null;
                    const isConnected =
                      !selectedId || edge.source === selectedId || edge.target === selectedId;
                    return (
                      <g key={`${edge.source}-${edge.type}-${edge.target}-${index}`}>
                        <line
                          x1={start.x}
                          y1={start.y}
                          x2={end.x}
                          y2={end.y}
                          className={isConnected ? styles.edge : styles.edgeDim}
                        />
                        {isConnected && (
                          <title>{edge.type.replaceAll('_', ' ').toLowerCase()}</title>
                        )}
                      </g>
                    );
                  })}
                </g>
                <g>
                  {visibleNodes.map((node) => {
                    const point = positions.get(node.id);
                    if (!point) return null;
                    const selected = selectedId === node.id;
                    const radius = node.type === 'Opportunity' ? 10 : 7;
                    return (
                      <g
                        key={node.id}
                        className={styles.node}
                        transform={`translate(${point.x}, ${point.y})`}
                        role="button"
                        tabIndex={0}
                        aria-label={`${node.type}: ${node.label}`}
                        aria-pressed={selected}
                        onClick={() => setSelectedId(node.id)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') setSelectedId(node.id);
                        }}
                      >
                        <circle
                          r={selected ? radius + 4 : radius}
                          fill={getNodeColor(node.type)}
                          className={selected ? styles.nodeSelected : styles.nodeCircle}
                        />
                        <text x="13" y="4" className={styles.nodeLabel}>
                          {node.label.length > 26 ? `${node.label.slice(0, 24)}…` : node.label}
                        </text>
                        <title>{`${node.type}: ${node.label}`}</title>
                      </g>
                    );
                  })}
                </g>
              </svg>
            )}
          </div>

          <div className={styles.legend} aria-label="Graph node legend">
            {Object.entries(TYPE_COLORS).map(([type, color]) => (
              <span className={styles.legendItem} key={type}>
                <i style={{ backgroundColor: color }} />{type}
              </span>
            ))}
          </div>
        </div>

        <aside className={styles.detailsCard}>
          <p className={styles.eyebrow}>NODE DETAILS</p>
          {selectedNode ? (
            <>
              <span className={styles.typePill} style={{ borderColor: getNodeColor(selectedNode.type) }}>
                <i style={{ backgroundColor: getNodeColor(selectedNode.type) }} />{selectedNode.type}
              </span>
              <h2 className={styles.nodeTitle}>{selectedNode.label}</h2>
              <p className={styles.nodeId}>{selectedNode.id}</p>
              <div className={styles.connectionHeader}>
                <strong>Connected to</strong>
                <span>{selectedConnections.length}</span>
              </div>
              {selectedConnections.length ? (
                <ul className={styles.connectionList}>
                  {selectedConnections.slice(0, 12).map(({ edge, node }, index) => (
                    <li key={`${edge.type}-${node?.id}-${index}`}>
                      <button onClick={() => node && setSelectedId(node.id)}>
                        <i style={{ backgroundColor: getNodeColor(node?.type || '') }} />
                        <span>
                          <b>{node?.label}</b>
                          <small>{edge.type.replaceAll('_', ' ').toLowerCase()}</small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.muted}>This node has no connections in the current graph slice.</p>
              )}
            </>
          ) : (
            <p className={styles.muted}>Select a node in the map to inspect its connections.</p>
          )}
        </aside>
      </section>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className={styles.metric}>
      <strong>{value.toLocaleString()}</strong>
      <span>{label}</span>
    </div>
  );
}
