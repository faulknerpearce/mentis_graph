declare module 'd3-force-3d' {
  type Accessor<Node, T> = T | ((node: Node, index: number, nodes: Node[]) => T)

  export interface Force<Node> {
    (alpha: number): void
    initialize?: (nodes: Node[], ...args: unknown[]) => void
  }

  export interface CollisionForce<Node> extends Force<Node> {
    iterations(value: number): CollisionForce<Node>
    strength(value: number): CollisionForce<Node>
    radius(value: Accessor<Node, number>): CollisionForce<Node>
  }

  export interface PositionForce<Node> extends Force<Node> {
    strength(value: Accessor<Node, number>): PositionForce<Node>
  }

  export interface ManyBodyForce<Node> extends Force<Node> {
    strength(value: Accessor<Node, number>): ManyBodyForce<Node>
    distanceMax(value: number): ManyBodyForce<Node>
    theta(value: number): ManyBodyForce<Node>
  }

  export interface LinkForce<Node, Link> extends Force<Node> {
    links(value: Link[]): LinkForce<Node, Link>
    id(value: (node: Node) => string | number): LinkForce<Node, Link>
    distance(value: Accessor<Link, number>): LinkForce<Node, Link>
    strength(value: Accessor<Link, number>): LinkForce<Node, Link>
  }

  export interface Simulation<Node> {
    force(name: string, force: Force<Node> | null): Simulation<Node>
    stop(): Simulation<Node>
    tick(iterations?: number): Simulation<Node>
    alpha(value: number): Simulation<Node>
    alphaMin(value: number): Simulation<Node>
    alphaDecay(value: number): Simulation<Node>
    velocityDecay(value: number): Simulation<Node>
  }

  export function forceSimulation<Node = unknown>(nodes?: Node[], numDimensions?: number): Simulation<Node>
  export function forceManyBody<Node = unknown>(): ManyBodyForce<Node>
  export function forceLink<Node = unknown, Link = unknown>(links?: Link[]): LinkForce<Node, Link>
  export function forceCenter<Node = unknown>(x?: number, y?: number, z?: number): Force<Node>
  export function forceCollide<Node = unknown>(
    radius?: Accessor<Node, number>,
  ): CollisionForce<Node>
  export function forceX<Node = unknown>(x?: Accessor<Node, number>): PositionForce<Node>
  export function forceY<Node = unknown>(y?: Accessor<Node, number>): PositionForce<Node>
  export function forceZ<Node = unknown>(z?: Accessor<Node, number>): PositionForce<Node>
}
