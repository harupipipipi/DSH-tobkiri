/** Browser-side service provided as ctx.tobkiriPickers. */
export type PickerTarget = string | null; // Session ID, or the Settings surface.
export type Mode = 'single' | 'multiple';
export type EntityId<T extends string> = Readonly<{ type: T; id: string }>;
export type Selection<T extends string, M extends Mode> = M extends 'single'
  ? Readonly<{ mode: 'single'; value: EntityId<T> }>
  : Readonly<{ mode: 'multiple'; values: readonly EntityId<T>[] }>;

export interface Definition<M extends Mode> {
  readonly id: string;
  readonly label: string;
  readonly source: string;
  readonly action: string;
  readonly mode: M;
  readonly command?: `tb-${string}`;
  readonly surfaces: readonly ('settings' | 'composer')[];
}

export interface Item {
  readonly id: string;
  readonly label: string;
  readonly disabledReason?: string | null;
}

interface Request {
  readonly target: PickerTarget;
  readonly signal: AbortSignal;
}

export interface Source<T extends string> {
  readonly type: T;
  search(request: Request & { query: string; cursor: string | null; limit: number }):
    Promise<{ items: readonly Item[]; next?: string | null }>;
  resolve(request: Request & { ids: readonly string[] }): Promise<readonly Item[]>;
}

export interface Action<T extends string, M extends Mode> {
  readonly source: string;
  readonly type: T;
  readonly mode: M;
  allowed(target: PickerTarget): boolean;
  commit(request: Request & { value: Selection<T, M> }): Promise<boolean> | boolean;
}

export interface PickerRegistry {
  register<T extends string, M extends Mode>(definition: Definition<M>, bindings: {
    sources: ReadonlyMap<string, Source<T>>;
    actions: ReadonlyMap<string, Action<T, M>>;
  }): () => void;
}
