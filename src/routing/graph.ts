export type GraphNode = {
  id: number;
  lat: number;
  lon: number;
  signal: boolean;
  stop: boolean;
};

export type GraphEdge = {
  from: number;
  to: number;
  distanceM: number;
  wayId: number;
  highway: string;
  surface?: string;
  widthM?: number;
  lanes?: number;
};

export type RoutingGraph = {
  schemaVersion: 1;
  nodes: GraphNode[];
  edges: GraphEdge[];
};

