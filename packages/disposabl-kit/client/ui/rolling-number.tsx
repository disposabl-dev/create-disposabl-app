import { useEffect, useState } from "react";
import { cn, type HostProps } from "./utils";

export type RollDirection = "up" | "down" | null;
export type RollState = { prev: number; direction: RollDirection; tick: number };

export function nextRollState(state: RollState, value: number): RollState {
  if (Object.is(state.prev, value)) return state;
  const direction: RollDirection =
    Number.isFinite(state.prev) && Number.isFinite(value)
      ? value > state.prev
        ? "up"
        : "down"
      : null;
  return { prev: value, direction, tick: direction ? state.tick + 1 : state.tick };
}

export type RollingNumberProps = Omit<HostProps<"span">, "children"> & {
  value: number;
  format?: (value: number) => string;
  prefix?: string;
  suffix?: string;
};

export function RollingNumber({
  value,
  format,
  prefix,
  suffix,
  className,
  ...props
}: RollingNumberProps) {
  const [roll, setRoll] = useState<RollState>(() => ({ prev: value, direction: null, tick: 0 }));
  let active = roll;
  if (!Object.is(roll.prev, value)) {
    active = nextRollState(roll, value);
    setRoll(active);
  }

  useEffect(() => {
    if (!active.direction) return;
    const timer = setTimeout(
      () => setRoll((cur) => (cur.direction ? { ...cur, direction: null } : cur)),
      220,
    );
    return () => clearTimeout(timer);
  }, [active.tick, active.direction]);

  return (
    <span
      className={cn(
        "inline-flex items-baseline tabular-nums",
        active.direction && "overflow-hidden",
        className,
      )}
      {...props}
    >
      {prefix ? <span className="whitespace-pre">{prefix}</span> : null}
      <span
        key={active.tick}
        className={cn(
          "inline-block",
          active.direction &&
            "transition-[opacity,translate,transform] duration-200 ease-out starting:opacity-0 motion-reduce:transition-none",
          active.direction === "up" && "starting:translate-y-1.5",
          active.direction === "down" && "starting:-translate-y-1.5",
        )}
      >
        {format ? format(value) : String(value)}
      </span>
      {suffix ? <span className="whitespace-pre">{suffix}</span> : null}
    </span>
  );
}
