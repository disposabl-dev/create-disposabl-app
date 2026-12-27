import { cn, type HostProps } from "./utils";

export function Skeleton({ className, ...props }: HostProps<"div">) {
  return <div className={cn("animate-pulse rounded-md bg-muted", className)} {...props} />;
}
