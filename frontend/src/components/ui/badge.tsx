import * as React from "react";
import { cn } from "@/lib/utils";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: "muted" | "accent" | "outline";
}

export function Badge({
  className,
  variant = "muted",
  ...props
}: BadgeProps) {
  const styles: Record<NonNullable<BadgeProps["variant"]>, string> = {
    muted: "bg-muted text-muted-foreground border-transparent",
    accent: "bg-softblue-bg text-softblue-fg border-softblue-border/80",
    outline: "bg-transparent text-muted-foreground border-border",
  };

  return (
    <span
      className={cn(
        "inline-flex items-center rounded px-1.5 py-0.5 text-[10.5px] font-medium leading-none border",
        styles[variant],
        className
      )}
      {...props}
    />
  );
}
