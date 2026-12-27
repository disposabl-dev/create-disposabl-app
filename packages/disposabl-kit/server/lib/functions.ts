import type {
  FunctionType,
  RegisteredAction,
  RegisteredMutation,
  RegisteredQuery,
} from "convex/server";
import type { GenericValidator, Infer, ObjectType, PropertyValidators } from "convex/values";

export type Platforms = boolean | { api?: boolean; mcp?: boolean };
export type McpUiCsp = {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
};
export type McpUiMeta = {
  component?: string;
  resource?: string;
  export?: string;
  title?: string;
  description?: string;
  visibility?: Array<"model" | "app">;
  csp?: McpUiCsp;
  prefersBorder?: boolean;
};

type PlatformMeta = {
  platforms?: Platforms;
  description?: string;
  destructive?: boolean;
  ui?: string | McpUiMeta;
};
type Definition = PlatformMeta & { args: PropertyValidators; returns: GenericValidator };

// Share via Symbol.for so peer-qualified copies of @disposabl/kit across workspace packages see identical metadata.
const EXPOSED_REGISTRY_KEY = Symbol.for("@disposabl/kit/exposed-functions");
type ExposedRegistry = WeakMap<object, Definition & { kind: FunctionType }>;
export const exposed: ExposedRegistry = ((
  globalThis as Record<symbol, ExposedRegistry | undefined>
)[EXPOSED_REGISTRY_KEY] ??= new WeakMap());

function expose<D, R extends object>(builder: (definition: D) => R, kind: FunctionType) {
  return (definition: D & Definition): R => {
    const fn = builder(definition);
    const { platforms, args, returns, description, destructive, ui } = definition;
    if (platforms === true || (platforms && (platforms.api || platforms.mcp))) {
      exposed.set(fn, { kind, platforms, args, returns, description, destructive, ui });
    }
    return fn;
  };
}

type BuilderCtx<B> = B extends {
  (func: { args: PropertyValidators; handler: (ctx: infer C, args: any) => any }): any;
}
  ? C
  : never;
type ExposedBuilder<Kind extends FunctionType, Ctx> = <
  Args extends PropertyValidators,
  Returns extends GenericValidator,
>(
  definition: PlatformMeta & {
    args: Args;
    returns: Returns;
    handler: (ctx: Ctx, args: ObjectType<Args>) => Promise<Infer<Returns>> | Infer<Returns>;
  },
) => Kind extends "query"
  ? RegisteredQuery<"internal", ObjectType<Args>, Promise<Infer<Returns>>>
  : Kind extends "mutation"
    ? RegisteredMutation<"internal", ObjectType<Args>, Promise<Infer<Returns>>>
    : RegisteredAction<"internal", ObjectType<Args>, Promise<Infer<Returns>>>;

export function createExposedBuilders<
  Q extends (...args: any[]) => any,
  M extends (...args: any[]) => any,
  A extends (...args: any[]) => any,
>(builders: {
  internalQuery: Q;
  internalMutation: M;
  internalAction: A;
}): {
  internalQuery: ExposedBuilder<"query", BuilderCtx<Q>>;
  internalMutation: ExposedBuilder<"mutation", BuilderCtx<M>>;
  internalAction: ExposedBuilder<"action", BuilderCtx<A>>;
} {
  return {
    internalQuery: expose(
      builders.internalQuery as (def: any) => object,
      "query",
    ) as unknown as ExposedBuilder<"query", BuilderCtx<Q>>,
    internalMutation: expose(
      builders.internalMutation as (def: any) => object,
      "mutation",
    ) as unknown as ExposedBuilder<"mutation", BuilderCtx<M>>,
    internalAction: expose(
      builders.internalAction as (def: any) => object,
      "action",
    ) as unknown as ExposedBuilder<"action", BuilderCtx<A>>,
  };
}
