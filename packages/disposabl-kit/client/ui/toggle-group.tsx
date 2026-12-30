import { Toggle as OneToggle, ToggleGroup as OneToggleGroup } from "one/ui";
import { createContext, useContext, type ComponentProps } from "react";
import { toggleVariants, type ToggleSize, type ToggleVariant } from "./toggle";
import { canvasTriggerProps, partClassName } from "./utils";

const IS_IOS = process.env.ONE_PLATFORM === "ios";
const ToggleGroupContext = createContext<{ variant: ToggleVariant; size: ToggleSize }>({
  variant: "default",
  size: "default",
});

export type ToggleGroupProps = Omit<ComponentProps<typeof OneToggleGroup>, "size"> & {
  variant?: ToggleVariant;
  size?: ToggleSize;
};

export function ToggleGroup({
  variant = "default",
  size = "default",
  className,
  children,
  ...props
}: ToggleGroupProps) {
  return (
    <ToggleGroupContext.Provider value={{ variant, size }}>
      <OneToggleGroup
        className={partClassName(
          IS_IOS
            ? "inline-flex flex-wrap items-center gap-1.5 data-[orientation=vertical]:flex-col"
            : "inline-flex items-center gap-1 rounded-lg bg-muted p-1 data-[orientation=vertical]:flex-col",
          className,
        )}
        {...props}
      >
        {children}
      </OneToggleGroup>
    </ToggleGroupContext.Provider>
  );
}

export type ToggleGroupItemProps = Omit<ComponentProps<typeof OneToggle>, "size"> & {
  variant?: ToggleVariant;
  size?: ToggleSize;
};

export function ToggleGroupItem({ variant, size, className, ...props }: ToggleGroupItemProps) {
  const ctx = useContext(ToggleGroupContext);
  const canvasProps = canvasTriggerProps("tab");
  if (IS_IOS) return <OneToggle {...canvasProps} className={className} {...props} />;
  return (
    <OneToggle
      {...canvasProps}
      className={partClassName(
        toggleVariants({
          variant: variant ?? ctx.variant,
          size: size ?? ctx.size,
          className: "rounded-sm",
        }),
        className,
      )}
      {...props}
    />
  );
}
