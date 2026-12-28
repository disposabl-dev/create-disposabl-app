import type { useLoader } from "one";
import type { ReactNode } from "react";
import type { RouteSeoMeta } from "./load-seo";

type WithOptionalSeo<T> = T extends { seo: infer S } ? Omit<T, "seo"> & { seo?: S } : T;

// One revives server-rendered Markdown into React nodes before the page renders.
export type ContentRouteProps<Loader extends (...args: never[]) => Promise<unknown>> = {
  data: WithOptionalSeo<ReturnType<typeof useLoader<() => ReturnType<Loader>>>>;
  appName: string;
  logo: ReactNode;
  seo?: RouteSeoMeta;
};
